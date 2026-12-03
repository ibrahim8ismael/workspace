import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Hand,
  Bell,
  CalendarDays,
  X,
  LayoutGrid,
  Map as MapIcon,
  Mic,
  MicOff,
  MessageCircle,
  Settings2,
  UserPlus,
  Volume2,
  PanelLeftClose,
  PanelLeftOpen,
  MonitorUp,
  MonitorOff,
  Video,
  VideoOff,
} from 'lucide-react';
import { OFFICE_LIMITS } from '@gather/contracts';
import type { AccountDto } from '@gather/contracts';
import type { OfficeWorkspaceDetail } from '../../lib/api';
import { ApiClient, ApiError } from '../../lib/api';
import { DEFAULT_LOOK } from '../../../avatarLook';
import VivoScene from '../../../VivoScene';
import type { Overrides } from '../../../../shared/office-objects.js';
import { SpaceChatNavigation, SpaceChatView } from './space-chat';
import { useSpaceChat } from './use-space-chat';
import type { Participant } from '../../../types';
import { LocalMediaPreview } from '../office/local-media-preview';
import { AudioLevelMeter } from '../office/AudioLevelMeter';
import { LocalCameraControl } from '../office/LocalCameraControl';
import { currentMediaPermission, useMediaSetup } from '../office/media-setup-preferences';
import { MicrophonePermission } from '../office/microphone-permission';
import { AppLink } from '../../routing/AppLink';
import { companySettingsPath, officePath, type OfficePage } from '../../routing/routes';
import { OfficeClient } from '../office/office-client';
import { OfficeReconnectSupervisor } from '../office/office-reconnect-supervisor';
import {
  conversationMediaContextKey,
  latestMeetingConversation,
  latestProximityConversation,
  latestVideoCallConversation,
} from '../office/proximity-conversation';
import {
  ProximityAudioSession,
  type ProximityAudioStatus,
  type ProximityRemoteVideoTrack,
  type ProximityRemoteScreenShare,
  type ProximityVideoTrack,
} from '../office/proximity-audio-session';
import { OfficeMeetingView } from '../office/OfficeMeetingView';
import { RoomAccessControls } from '../office/RoomAccessControls';
import { availableDeskAt, useDeskClaims } from '../office/desk-claims';
import { MeetingScreenShareViewer } from '../office/meeting-screen-share-viewer';
import { VideoCallTrackView } from '../office/video-call-track-view';
import { RemoteAudioPlayback } from '../office/remote-audio-playback';
import {
  canPublishDesktopScreen,
  MeetingScreenShareController,
} from '../office/meeting-screen-share';
import { effectsVolume } from '../../../footsteps';
import { notifyReceivedWaves, WaveNotificationSound } from '../office/wave-notification';
import { CompanyInvitationManager } from './CompanyInvitationManager';
import { WorkspacePeopleDirectory } from './WorkspacePeopleDirectory';
import './office-preview.css';

const CommonsScene = lazy(() =>
  import('../../../commons-preview/CommonsScene').then((module) => ({
    default: module.CommonsScene,
  })),
);
const LiveCommonsScene = lazy(() =>
  import('../../../commons-preview/LiveCommonsScene').then((module) => ({
    default: module.LiveCommonsScene,
  })),
);

type OfficeSection = 'office' | 'chat' | 'calendar' | 'activity' | 'invitations';
const proximityVoiceEnabled = import.meta.env.VITE_PROXIMITY_VOICE_ENABLED !== 'false';
function sceneAvatarForAppearance(appearance: { bodyId: string; paletteId: string }) {
  if (appearance.bodyId === 'commons-worker' && appearance.paletteId === 'teal')
    return DEFAULT_LOOK;
  return undefined;
}

type Props = {
  routePage?: OfficePage;
  onNavigatePage?: (page: OfficePage, replace?: boolean) => void;
  account: AccountDto;
  api: ApiClient;
  detail: OfficeWorkspaceDetail;
  mutationPending: boolean;
  runMutation: <T>(action: () => Promise<T>) => Promise<T>;
  onUnauthorized: (notice?: string) => void;
  onBack: () => void;
  onOpenSecurity: () => void;
};

export function CompanyOfficePreview({
  routePage,
  onNavigatePage,
  account,
  api,
  detail,
  mutationPending,
  runMutation,
  onUnauthorized,
  onBack,
  onOpenSecurity,
}: Props) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const onUnauthorizedRef = useRef(onUnauthorized);
  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);
  const client = useMemo(
    () => new OfficeClient(api, detail.id, detail.officeId),
    [api, detail.id, detail.officeId],
  );
  const state = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot);
  const reconnectSupervisor = useMemo(() => new OfficeReconnectSupervisor(client), [client]);
  useEffect(() => {
    reconnectSupervisor.start();
    return () => reconnectSupervisor.stop();
  }, [reconnectSupervisor]);
  const reconnectState = useSyncExternalStore(
    reconnectSupervisor.subscribe,
    reconnectSupervisor.getSnapshot,
    reconnectSupervisor.getSnapshot,
  );
  const [waveSound] = useState(() => new WaveNotificationSound());
  const seenWaveNotifications = useRef(new Set<string>());
  const connected = state.status === 'connected';
  const [entryMicrophone] = useState(() => new LocalMediaPreview('microphone'));
  const [microphonePermission] = useState(() => new MicrophonePermission());
  const permissionState = useSyncExternalStore(
    microphonePermission.subscribe,
    microphonePermission.getSnapshot,
    microphonePermission.getSnapshot,
  );
  const [permissionWaitLong, setPermissionWaitLong] = useState(false);
  const entryAudio = useSyncExternalStore(
    entryMicrophone.subscribe,
    entryMicrophone.getSnapshot,
    entryMicrophone.getSnapshot,
  );
  const joinWithMicrophone = useRef(false);
  useEffect(
    () => () => {
      entryMicrophone.stop();
      microphonePermission.cancel();
    },
    [entryMicrophone, microphonePermission],
  );

  const participationId = connected ? (state.ready?.participationId ?? null) : null;
  useEffect(() => {
    if (!participationId) waveSound.stop();
    notifyReceivedWaves(state.waves, participationId, seenWaveNotifications.current, () => {
      waveSound.play(effectsVolume(), effectsVolume);
    });
  }, [state.waves, participationId, waveSound]);
  useEffect(() => () => waveSound.stop(), [waveSound]);
  const latestConversation = latestProximityConversation(
    state.conversationUpdates,
    participationId,
  );
  const activeProximityConversation =
    latestConversation?.state === 'active' && latestConversation.mediaReady
      ? latestConversation
      : null;
  const latestMeeting = latestMeetingConversation(state.conversationUpdates, participationId);
  const activeMeetingConversation =
    latestMeeting?.state === 'active' && latestMeeting.mediaReady ? latestMeeting : null;
  const sharedMeeting =
    latestMeeting && latestMeeting.participants.length >= 2 ? latestMeeting : null;
  const [meetingViewId, setMeetingViewId] = useState<string | null>(null);
  const meetingView = !!sharedMeeting && meetingViewId === sharedMeeting.conversationId;

  const latestVideoCall = latestVideoCallConversation(state.conversationUpdates, participationId);
  const activeVideoCall =
    latestVideoCall?.state === 'active' && latestVideoCall.mediaReady ? latestVideoCall : null;
  const activeMeetingPresentation = activeMeetingConversation
    ? (state.meetingScreenShareUpdates.find(
        (update) =>
          update.officeEpoch === state.ready?.snapshot.officeEpoch &&
          update.conversationId === activeMeetingConversation.conversationId &&
          update.zoneId === activeMeetingConversation.zoneId,
      )?.presentation ?? null)
    : null;
  const activeProximityPresentation = activeProximityConversation
    ? (state.proximityScreenShareUpdates.find(
        (update) =>
          update.officeEpoch === state.ready?.snapshot.officeEpoch &&
          update.conversationId === activeProximityConversation.conversationId &&
          update.zoneId === undefined,
      )?.presentation ?? null)
    : null;
  const activeScreenSharePresentation = activeMeetingPresentation ?? activeProximityPresentation;
  const screenPresenterName = activeScreenSharePresentation
    ? ((activeMeetingConversation ?? activeProximityConversation)?.participants.find(
        (participant) =>
          participant.participationId === activeScreenSharePresentation.presenterParticipationId,
      )?.displayName ?? 'A meeting participant')
    : '';
  const voiceMembership = latestVideoCall ?? latestMeeting ?? latestConversation;
  const voiceMembershipKey = voiceMembership
    ? `${voiceMembership.kind}:${voiceMembership.conversationId}:${participationId}`
    : null;
  const activeVoiceConversation =
    activeVideoCall ?? activeMeetingConversation ?? activeProximityConversation;
  const activeVoiceContextKey = conversationMediaContextKey(
    activeVoiceConversation,
    participationId,
  );
  const [officeActionError, setOfficeActionError] = useState('');
  const [officeActionPending, setOfficeActionPending] = useState(false);
  const [wavePending, setWavePending] = useState(false);
  const [meetingRouteMessage, setMeetingRouteMessage] = useState('');
  const [invitationPending, setInvitationPending] = useState(false);
  const [invitationFeedback, setInvitationFeedback] = useState<{
    recipientId: string;
    message: string;
  } | null>(null);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [selectedOfflineMemberId, setSelectedOfflineMemberId] = useState<string | null>(null);
  const [memberActionMessage, setMemberActionMessage] = useState('');
  const [navigationTarget, setNavigationTarget] = useState<
    | {
        x: number;
        y: number;
        nonce: number;
        participantId: string;
      }
    | undefined
  >();
  const navigationNonce = useRef(0);
  const selectionTrigger = useRef<HTMLElement | SVGElement | null>(null);
  const memberCardRef = useRef<HTMLElement | null>(null);
  const officeMapRef = useRef<HTMLElement | null>(null);
  const closeMemberCard = useCallback((restoreFocus = true) => {
    setSelectedMemberId(null);
    setSelectedOfflineMemberId(null);
    setMemberActionMessage('');
    setNavigationTarget(undefined);
    if (restoreFocus) requestAnimationFrame(() => selectionTrigger.current?.focus());
  }, []);

  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && selectedMemberId) closeMemberCard();
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [selectedMemberId, closeMemberCard]);
  const [proximityOptIn, setProximityOptIn] = useState<{
    participationId: string;
    enabled: true;
  } | null>(null);
  const [proximityPending, setProximityPending] = useState(false);
  const [proximityAudioStatus, setProximityAudioStatus] = useState<ProximityAudioStatus>('off');
  const [proximityAudioError, setProximityAudioError] = useState('');
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false);
  const [audioPlayback] = useState(() => new RemoteAudioPlayback(setAudioPlaybackBlocked));
  const [microphoneIntent, setMicrophoneIntent] = useState<string | null>(null);
  const remoteAudioContainer = useRef<HTMLDivElement>(null);
  const mediaContextKey = useRef<string | null>(null);
  const [voiceActivity, setVoiceActivity] = useState<{
    contextKey: string | null;
    ids: readonly string[];
  }>({ contextKey: null, ids: [] });
  const speakingIds = useMemo(() => {
    if (
      !activeVoiceContextKey ||
      voiceActivity.contextKey !== activeVoiceContextKey ||
      (proximityAudioStatus !== 'live' && proximityAudioStatus !== 'muted')
    )
      return [];
    const members = new Set(
      activeVoiceConversation?.participants.map((member) => member.participationId),
    );
    return voiceActivity.ids.filter(
      (id) => members.has(id) && (id !== participationId || proximityAudioStatus === 'live'),
    );
  }, [
    activeVoiceContextKey,
    activeVoiceConversation,
    participationId,
    proximityAudioStatus,
    voiceActivity,
  ]);
  const microphoneMembershipKey = useRef(voiceMembershipKey);
  const audioParticipation = useRef(participationId);
  const proximityAudio = useRef<ProximityAudioSession | null>(null);
  const [videoCallMediaConsent, setVideoCallMediaConsent] = useState<string | null>(null);
  const [videoCallCameraEnabled, setVideoCallCameraEnabled] = useState(false);
  const [videoCallActionPending, setVideoCallActionPending] = useState(false);
  const handleMicrophonePermissionLost = useCallback(() => {
    if (entryMicrophone.getSnapshot().status === 'on') entryMicrophone.stop();
    microphonePermission.cancel();
    setMicrophoneIntent(null);
    void proximityAudio.current?.setMicrophoneEnabled(false);
  }, [entryMicrophone, microphonePermission]);
  const microphoneSetup = useMediaSetup(account.id, 'microphone', handleMicrophonePermissionLost);
  useEffect(() => {
    if (microphoneSetup.remembered) void microphonePermission.restoreBrowserPermission();
  }, [microphonePermission, microphoneSetup.remembered]);
  const [cameraAction, setCameraAction] = useState<{
    contextKey: string;
    pending: boolean;
    message: string;
  } | null>(null);
  const [remoteScreenShares, setRemoteScreenShares] = useState<ProximityRemoteScreenShare[]>([]);
  const [remoteVideoTracks, setRemoteVideoTracks] = useState<ProximityRemoteVideoTrack[]>([]);
  const [localCameraTrack, setLocalCameraTrack] = useState<ProximityVideoTrack | null>(null);
  const [proximityAudioStage, setProximityAudioStage] = useState('authorizing');
  const [meetingScreenShare] = useState(() => new MeetingScreenShareController());
  const meetingScreenShareState = useSyncExternalStore(
    meetingScreenShare.subscribe,
    meetingScreenShare.getSnapshot,
    meetingScreenShare.getSnapshot,
  );
  const desktopScreenShareSupported = canPublishDesktopScreen();
  const screenSharingEnabled = state.ready?.features.screenSharing === true;
  const proximityOptedIn = Boolean(
    connected && proximityOptIn?.participationId === participationId && proximityOptIn.enabled,
  );
  const [zoom, setZoom] = useState(1.35);
  const [localSection, setLocalSection] = useState<OfficeSection>('office');
  const [sidebarOpen, setSidebarOpen] = useState(
    () => !globalThis.matchMedia?.('(max-width: 760px)').matches,
  );
  const [memberRefresh, setMemberRefresh] = useState(0);
  const memberDirectoryKey = `${detail.id}:${memberRefresh}`;
  const [memberDirectory, setMemberDirectory] = useState<{
    key: string;
    members: Awaited<ReturnType<ApiClient['workspaceMembers']>>;
    loading: boolean;
    error: string;
  }>({ key: `${detail.id}:0`, members: [], loading: true, error: '' });
  const memberDirectoryCurrent = memberDirectory.key === memberDirectoryKey;
  const workspaceMembers = memberDirectoryCurrent ? memberDirectory.members : [];
  const workspaceMembersLoading = !memberDirectoryCurrent || memberDirectory.loading;
  const workspaceMembersError = memberDirectoryCurrent ? memberDirectory.error : '';
  const section = routePage && routePage !== 'entry' ? routePage : localSection;
  const deskClaims = useDeskClaims(
    api,
    detail.id,
    detail.officeId,
    state.bootstrap?.mapVersion,
    participationId,
    section === 'office',
  );
  const selectedMember = connected
    ? selectedMemberId
      ? (state.snapshot?.participants.find(
          (participant) => participant.participationId === selectedMemberId,
        ) ?? null)
      : selectedOfflineMemberId
        ? (state.snapshot?.participants.find(
            (participant) => participant.userId === selectedOfflineMemberId,
          ) ?? null)
        : null
    : null;
  const selectedOfflineMember =
    selectedOfflineMemberId && !selectedMember
      ? (workspaceMembers.find((member) => member.userId === selectedOfflineMemberId) ?? null)
      : null;
  const selectedDirectoryUserId =
    selectedMember?.userId ?? selectedOfflineMember?.userId ?? selectedOfflineMemberId ?? null;
  useEffect(() => {
    if (selectedMemberId || selectedOfflineMemberId)
      memberCardRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [selectedMemberId, selectedOfflineMemberId]);
  const selectOnlineMember = useCallback(
    (
      entry: { member: { userId: string }; participant: { participationId: string } },
      trigger: HTMLButtonElement,
    ) => {
      selectionTrigger.current = trigger;
      setSelectedOfflineMemberId(null);
      setSelectedMemberId(entry.participant.participationId);
      setMemberActionMessage('');
    },
    [],
  );
  const selectOfflineMember = useCallback(
    (member: { userId: string }, trigger: HTMLButtonElement) => {
      selectionTrigger.current = trigger;
      setSelectedMemberId(null);
      setSelectedOfflineMemberId(member.userId);
      setMemberActionMessage('');
    },
    [],
  );
  const retryMemberDirectory = useCallback(() => setMemberRefresh((n) => n + 1), []);
  const meetingParticipationIds = useMemo(
    () => new Set((state.meetingZones?.zones ?? []).flatMap((zone) => zone.admittedMembers)),
    [state.meetingZones],
  );
  const setSection = (next: OfficeSection) => {
    if (next !== 'office') closeMemberCard(false);
    if (onNavigatePage) onNavigatePage(next);
    else setLocalSection(next);
  };
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void api.workspaceMembers(detail.id, controller.signal).then(
      (members) => {
        if (current)
          setMemberDirectory({ key: memberDirectoryKey, members, loading: false, error: '' });
      },
      (caught: unknown) => {
        if (!current || controller.signal.aborted) return;
        if (caught instanceof ApiError && (caught.status === 401 || caught.status === 403))
          onUnauthorizedRef.current('Your access to this space changed.');
        setMemberDirectory({
          key: memberDirectoryKey,
          members: [],
          loading: false,
          error:
            caught instanceof ApiError && (caught.status === 401 || caught.status === 403)
              ? ''
              : 'Could not load the member directory.',
        });
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [api, detail.id, memberDirectoryKey]);
  const joiningFromEntry = useRef(false);
  const previousPage = useRef(routePage);
  useEffect(() => {
    if (routePage === 'entry' && previousPage.current !== 'entry') {
      joiningFromEntry.current = false;
      entryMicrophone.stop();
      microphonePermission.cancel();
      setMicrophoneIntent(null);
      void proximityAudio.current?.stop();
      client.close();
    } else if (
      routePage &&
      routePage !== 'entry' &&
      !['connected', 'connecting'].includes(client.getSnapshot().status)
    ) {
      void client.connect();
    }
    previousPage.current = routePage;
  }, [routePage, client, entryMicrophone, microphonePermission]);
  useEffect(() => {
    if (connected && joiningFromEntry.current) {
      joiningFromEntry.current = false;
      onNavigatePage?.('office');
    }
  }, [connected, onNavigatePage]);
  const chat = useSpaceChat(
    api,
    detail.id,
    detail.officeId,
    account.id,
    state.spaceChatEvents,
    connected,
    onUnauthorized,
  );

  useEffect(() => {
    titleRef.current?.focus();
  }, [connected]);

  useEffect(() => () => client.close(), [client]);

  useEffect(
    () => () => {
      void meetingScreenShare.stop();
    },
    [meetingScreenShare],
  );

  useEffect(() => {
    let active = true;
    const session = new ProximityAudioSession(
      (status, error) => {
        if (!active) return;
        setProximityAudioStatus(status);
        setProximityAudioError(error ?? '');
        if (status === 'error') microphonePermission.cancel();
        if (status === 'muted' && error) setMicrophoneIntent(null);
      },
      (track, identity) => audioPlayback.attach(track, identity, remoteAudioContainer.current),
      undefined,
      (identities) => {
        if (!active) return;
        const contextKey = mediaContextKey.current;
        const ids = [...identities].sort();
        setVoiceActivity((previous) =>
          previous.contextKey === contextKey &&
          previous.ids.length === ids.length &&
          previous.ids.every((id, index) => id === ids[index])
            ? previous
            : { contextKey, ids },
        );
      },
      (stage) => {
        setProximityAudioStage(stage);
        if (stage === 'capturing') setPermissionWaitLong(false);
      },
    );
    proximityAudio.current = session;
    const unsubscribeScreenShares = session.subscribeRemoteScreenShares(() =>
      setRemoteScreenShares(session.getRemoteScreenShares()),
    );
    const unsubscribeRemoteVideo = session.subscribeRemoteVideoTracks(() =>
      setRemoteVideoTracks(session.getRemoteVideoTracks()),
    );
    const unsubscribeLocalCamera = session.subscribeLocalCamera(() =>
      setLocalCameraTrack(session.getLocalCameraTrack()),
    );
    setRemoteScreenShares(session.getRemoteScreenShares());
    setRemoteVideoTracks(session.getRemoteVideoTracks());
    setLocalCameraTrack(session.getLocalCameraTrack());
    return () => {
      active = false;
      unsubscribeScreenShares();
      unsubscribeRemoteVideo();
      unsubscribeLocalCamera();
      void session.stop();
      proximityAudio.current = null;
    };
  }, [audioPlayback, microphonePermission]);

  useLayoutEffect(() => {
    mediaContextKey.current = activeVoiceContextKey;
    return () => {
      mediaContextKey.current = null;
      // Cut reception synchronously; the membership effect below decides whether microphone
      // intent belongs to the new conversation.
      void meetingScreenShare.stop();
      void proximityAudio.current?.stop(true);
    };
  }, [activeVoiceContextKey, voiceMembershipKey, meetingScreenShare]);

  useEffect(() => {
    if (!participationId) {
      microphonePermission.cancel();
      return;
    }
    if (audioParticipation.current !== participationId) {
      audioParticipation.current = participationId;
      setMicrophoneIntent(null);
      microphoneMembershipKey.current = null;
      microphonePermission.cancel();
      proximityAudio.current?.clearMicrophoneIntent();
      void proximityAudio.current?.stop();
    }
  }, [participationId, microphonePermission]);

  useEffect(() => {
    const waitingForCapture =
      permissionState.status === 'requesting' ||
      (proximityAudioStatus === 'connecting' && proximityAudioStage === 'capturing');
    if (!waitingForCapture) return;
    const timer = window.setTimeout(() => setPermissionWaitLong(true), 5000);
    return () => window.clearTimeout(timer);
  }, [permissionState.status, proximityAudioStatus, proximityAudioStage]);

  useEffect(() => {
    const previousKey = microphoneMembershipKey.current;
    if (previousKey === voiceMembershipKey) return;
    microphoneMembershipKey.current = voiceMembershipKey;
    // Keep a user-authorized microphone intent made before the first group forms. A later
    // conversation replacement or forced leave must clear it; generation rotations keep the key.
    if (previousKey) {
      setMicrophoneIntent(null);
      proximityAudio.current?.clearMicrophoneIntent();
    }
  }, [voiceMembershipKey]);

  useEffect(() => {
    const conversation = activeVoiceConversation;
    if (!participationId || !conversation || !activeVoiceContextKey) return;
    if (conversation.kind === 'proximity' && !proximityOptedIn) return;
    const contextKey = activeVoiceContextKey;
    if (
      conversation.kind === 'video-call' &&
      videoCallMediaConsent === conversation.conversationId
    ) {
      void proximityAudio.current?.setMicrophoneEnabled(true);
      void proximityAudio.current?.setCameraEnabled(true);
    }
    if (microphoneIntent === participationId && permissionState.status === 'granted')
      void proximityAudio.current?.setMicrophoneEnabled(true);
    void proximityAudio.current?.start(
      (signal) =>
        api.proximityMediaToken(
          conversation.conversationId,
          {
            participationId,
            conversationVersion: conversation.version,
          },
          signal,
        ),
      () => mediaContextKey.current === contextKey,
      conversation.version,
      conversation.generation,
    );
  }, [
    api,
    participationId,
    microphoneIntent,
    videoCallMediaConsent,
    proximityOptedIn,
    activeVoiceConversation,
    activeVoiceContextKey,
    permissionState.status,
  ]);

  useEffect(() => {
    if (!participationId || !joinWithMicrophone.current) return;
    joinWithMicrophone.current = false;
    let current = true;
    setProximityPending(true);
    void client
      .setProximityOptIn(true)
      .then(() => {
        if (!current) return;
        microphonePermission.markGranted();
        setProximityOptIn({ participationId, enabled: true });
        setMicrophoneIntent(participationId);
      })
      .catch(() => {
        if (current)
          setProximityAudioError(
            'Could not enable nearby voice. Use the microphone button to retry.',
          );
      })
      .finally(() => {
        if (current) setProximityPending(false);
      });
    return () => {
      current = false;
    };
  }, [client, participationId, microphonePermission]);
  async function runOfficeAction(action: () => Promise<void>) {
    setOfficeActionError('');
    setOfficeActionPending(true);
    try {
      await action();
    } catch (error) {
      setOfficeActionError(
        error instanceof Error && error.message === 'meeting_locked'
          ? 'Meeting room is locked'
          : error instanceof Error
            ? `Office action failed (${error.message}).`
            : 'Office action failed.',
      );
    } finally {
      setOfficeActionPending(false);
    }
  }

  async function changeProximityOptIn() {
    const enabled = !proximityOptedIn;
    if (!participationId) return;
    setProximityPending(true);
    setProximityAudioError('');
    if (!enabled) {
      microphonePermission.cancel();
      setMicrophoneIntent(null);
      await proximityAudio.current?.stop();
    }
    try {
      await client.setProximityOptIn(enabled);
      setProximityOptIn(enabled ? { participationId, enabled: true } : null);
    } catch (error) {
      setProximityAudioError(
        error instanceof Error && error.message === 'participation_conflict'
          ? 'Leave the meeting before changing nearby voice.'
          : 'Could not update nearby voice. Check your connection and retry.',
      );
    } finally {
      setProximityPending(false);
    }
  }

  async function leaveProximityConversation() {
    microphonePermission.cancel();
    setMicrophoneIntent(null);
    if (!activeProximityConversation) return;
    await proximityAudio.current?.stop();
    await runOfficeAction(() =>
      client.leaveConversation(
        activeProximityConversation.conversationId,
        activeProximityConversation.version,
      ),
    );
  }

  async function leaveMeetingConversation() {
    setMicrophoneIntent(null);
    if (!activeMeetingConversation) return;
    await meetingScreenShare.stop();
    await proximityAudio.current?.stop();
    await runOfficeAction(() =>
      client.leaveMeeting(
        activeMeetingConversation.conversationId,
        activeMeetingConversation.version,
      ),
    );
  }

  async function joinMeeting(zoneId: string) {
    setOfficeActionError('');
    setOfficeActionPending(true);
    try {
      await client.joinMeeting(zoneId);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      setOfficeActionError(
        code === 'meeting_locked'
          ? 'Meeting room is locked'
          : code === 'room_full'
            ? 'This meeting room is full.'
            : code === 'zone_unavailable'
              ? 'Move fully inside the meeting room and try again.'
              : code === 'participation_conflict'
                ? 'Leave your current voice conversation before joining this meeting.'
                : 'Could not join the meeting. Check your connection and try again.',
      );
    } finally {
      setOfficeActionPending(false);
    }
  }

  async function toggleMeetingCamera() {
    const session = proximityAudio.current;
    const contextKey = activeVoiceContextKey;
    if (
      !session ||
      !contextKey ||
      (cameraAction?.pending && cameraAction.contextKey === contextKey)
    )
      return;
    setCameraAction({ contextKey, pending: true, message: '' });
    let message = '';
    try {
      await session.setCameraEnabled(!localCameraTrack, false);
    } catch (error) {
      message =
        error instanceof Error && error.name === 'NotAllowedError'
          ? 'Allow camera access in your browser and try again.'
          : 'Could not change your camera. Check your camera and try again.';
    } finally {
      if (mediaContextKey.current === contextKey)
        setCameraAction({ contextKey, pending: false, message });
    }
  }

  function startMeetingScreenShare() {
    const conversation = activeVoiceConversation;
    const session = proximityAudio.current;
    const contextKey = activeVoiceContextKey;
    if (
      !screenSharingEnabled ||
      !conversation ||
      (conversation.kind !== 'meeting' && conversation.kind !== 'proximity') ||
      !session ||
      !contextKey ||
      !desktopScreenShareSupported
    )
      return;
    void meetingScreenShare.start({
      reserve: (shareId) =>
        conversation.kind === 'meeting'
          ? client.startMeetingScreenShare(
              conversation.conversationId,
              conversation.version,
              shareId,
            )
          : client.startProximityScreenShare(
              conversation.conversationId,
              conversation.version,
              shareId,
            ),
      waitForPermission: (signal) => session.waitForScreenSharePermission(signal),
      publish: (track, shareId) => session.publishScreenShare(track, shareId),
      confirm: (shareId) =>
        conversation.kind === 'meeting'
          ? client.confirmMeetingScreenShare(conversation.conversationId, shareId)
          : client.confirmProximityScreenShare(conversation.conversationId, shareId),
      unpublish: (track) => session.unpublishScreenShare(track),
      release: (shareId) =>
        conversation.kind === 'meeting'
          ? client.stopMeetingScreenShare(conversation.conversationId, shareId)
          : client.stopProximityScreenShare(conversation.conversationId, shareId),
      isCurrent: () =>
        mediaContextKey.current === contextKey && client.getSnapshot().status === 'connected',
    });
  }

  const reportMeetingScreenShareFirstFrame = useCallback(
    (shareId: string, elapsedMs: number) => {
      const conversation = activeVoiceConversation;
      if (!conversation || (conversation.kind !== 'meeting' && conversation.kind !== 'proximity'))
        return;
      const report =
        conversation.kind === 'meeting'
          ? client.reportMeetingScreenShareFirstFrame(
              conversation.conversationId,
              shareId,
              elapsedMs,
            )
          : client.reportProximityScreenShareFirstFrame(
              conversation.conversationId,
              shareId,
              elapsedMs,
            );
      void report.catch(() => undefined);
    },
    [activeVoiceConversation, client],
  );

  async function toggleConversationMicrophone() {
    const session = proximityAudio.current;
    if (!session || !participationId) return;
    if (permissionState.status === 'requesting') {
      microphonePermission.cancel();
      setPermissionWaitLong(false);
      setMicrophoneIntent(null);
      void session.stop();
      return;
    }
    if (proximityAudioStatus === 'live') {
      setMicrophoneIntent(null);
      void session.setMicrophoneEnabled(false);
      return;
    }
    if (microphoneIntent === participationId && proximityAudioStatus !== 'error') {
      microphonePermission.cancel();
      setPermissionWaitLong(false);
      setMicrophoneIntent(null);
      void session.setMicrophoneEnabled(false);
      if (!activeVoiceConversation && proximityOptedIn) void changeProximityOptIn();
      return;
    }
    setPermissionWaitLong(false);
    setProximityAudioError('');
    const browserState = await currentMediaPermission('microphone');
    const current = client.getSnapshot();
    if (current.status !== 'connected' || current.ready?.participationId !== participationId)
      return;
    if (!(await microphonePermission.request(browserState))) return;
    const latest = client.getSnapshot();
    if (latest.status !== 'connected' || latest.ready?.participationId !== participationId) return;
    microphoneSetup.remember();
    setPermissionWaitLong(false);
    setMicrophoneIntent(participationId);
    if (proximityAudioStatus === 'muted') {
      void session.setMicrophoneEnabled(true);
      return;
    }
    if (!proximityOptedIn && !activeMeetingConversation) void changeProximityOptIn();
  }

  const keepOfficeShell = Boolean(
    !connected &&
    state.status !== 'idle' &&
    state.status !== 'ended' &&
    routePage !== 'entry' &&
    state.bootstrap &&
    state.ready &&
    state.snapshot,
  );
  const displayBootstrap = state.bootstrap;
  const displayReady = state.ready;
  const displaySnapshot = state.snapshot;

  if (!connected && !keepOfficeShell) {
    return (
      <main className="office-prejoin" data-workspace-id={detail.id}>
        <a className="skip-link" href="#join-office-form">
          Skip to office entry
        </a>
        <header className="office-prejoin-header">
          <AppLink
            to="/companies"
            className="office-prejoin-brand"
            aria-label="Back to companies"
            onNavigate={onBack}
          >
            <span className="office-prejoin-logo" aria-hidden="true">
              <LayoutGrid size={19} />
            </span>
            <strong>{detail.name}</strong>
          </AppLink>
          <div className="office-prejoin-account" title={account.email}>
            <span aria-hidden="true">{account.displayName.slice(0, 1).toUpperCase()}</span>
            <span>{account.email}</span>
          </div>
        </header>

        <section
          className="office-prejoin-content office-prejoin-content-audio-only"
          aria-label="Join the office"
        >
          <form
            id="join-office-form"
            className="office-audio-preview"
            aria-label="Join the office"
            onSubmit={(event) => {
              event.preventDefault();
              joiningFromEntry.current = true;
              joinWithMicrophone.current = entryMicrophone.getSnapshot().status === 'on';
              entryMicrophone.stop();
              void client.connect();
            }}
          >
            <h1 className="office-entry-title" ref={titleRef} tabIndex={-1}>
              {detail.name}
            </h1>
            <div className="office-audio-preview-heading">
              <span>Audio preview</span>
              <span className={`office-audio-status ${entryAudio.status === 'on' ? 'is-on' : ''}`}>
                <span aria-hidden="true" />
                {entryAudio.status === 'on'
                  ? 'Microphone on'
                  : entryAudio.status === 'requesting'
                    ? 'Connecting…'
                    : 'Microphone off'}
              </span>
            </div>
            <div className="office-audio-preview-display">
              <AudioLevelMeter stream={entryMicrophone.getStream()} />
              <span className="office-audio-preview-label">
                {entryAudio.status === 'on'
                  ? 'Speak to check your audio'
                  : 'Your microphone is muted'}
              </span>
            </div>
            <button
              type="button"
              className="office-entry-microphone"
              aria-pressed={entryAudio.status === 'on'}
              aria-label={
                entryAudio.status === 'on'
                  ? 'Turn microphone off'
                  : entryAudio.status === 'requesting'
                    ? 'Cancel microphone access'
                    : 'Turn microphone on'
              }
              disabled={state.status === 'connecting' || !proximityVoiceEnabled}
              onClick={() =>
                void entryMicrophone.toggle().then(() => {
                  if (entryMicrophone.getSnapshot().status === 'on') microphoneSetup.remember();
                })
              }
            >
              {entryAudio.status === 'on' ? <Mic size={19} /> : <MicOff size={19} />}
              {entryAudio.status === 'on'
                ? 'Turn microphone off'
                : entryAudio.status === 'requesting'
                  ? 'Cancel microphone access'
                  : 'Turn microphone on'}
            </button>
            {state.message && state.status !== 'connecting' && (
              <p className="office-prejoin-error" role="alert">
                {state.message}
              </p>
            )}
            {state.status === 'connecting' && (
              <p className="office-prejoin-connecting" role="status" aria-live="polite">
                Connecting to the office…
              </p>
            )}
            <button
              className="primary office-entry-join"
              type="submit"
              disabled={state.status === 'connecting' || entryAudio.status === 'requesting'}
            >
              {state.status === 'connecting' ? 'Joining…' : 'Join'}
            </button>
            <p role="status" aria-live="polite">
              {!proximityVoiceEnabled
                ? 'Nearby voice is unavailable in this deployment.'
                : entryAudio.status === 'on'
                  ? 'Your audio stays local until you join the office.'
                  : microphoneSetup.message ||
                    'Join with your microphone off, or turn it on before you join.'}
            </p>
            {entryAudio.message && (
              <p role="alert" className="office-prejoin-error">
                {entryAudio.message}
              </p>
            )}
          </form>
        </section>
      </main>
    );
  }

  if (
    !displayBootstrap ||
    !displayReady ||
    !displaySnapshot ||
    displaySnapshot.participants.some(
      (participant) => !sceneAvatarForAppearance(participant.appearance),
    )
  ) {
    return (
      <main className="office-prejoin" data-workspace-id={detail.id}>
        <section className="office-prejoin-content" aria-labelledby="office-data-error-title">
          <div className="office-prejoin-form-wrap">
            <h1 id="office-data-error-title" ref={titleRef} tabIndex={-1}>
              Office data unavailable
            </h1>
            <p role="alert">
              The office map or participant appearance is missing or unsupported in this frontend.
              Return to your companies and try again.
            </p>
            <AppLink to="/companies" className="primary" onNavigate={onBack}>
              Back to companies
            </AppLink>
          </div>
        </section>
      </main>
    );
  }

  const bootstrap = displayBootstrap;
  const ready = displayReady;
  const snapshot = displaySnapshot;
  const mapId = bootstrap.manifest.mapId;
  const mapName = mapId === 'vivo' ? 'Vivo' : mapId === 'workspace' ? 'Workspace' : 'Commons';
  const participantCount = snapshot.participants.length;
  const conversationMembers = activeProximityConversation?.participants ?? [];
  const conversationMemberNames = conversationMembers.map((participant) =>
    participant.participationId === ready.participationId
      ? `${participant.displayName} (you)`
      : participant.displayName,
  );
  const conversationPartnerNames = conversationMembers
    .filter((participant) => participant.participationId !== ready.participationId)
    .map((participant) => participant.displayName);
  const conversationPartners = conversationPartnerNames.join(', ');
  const nearbyVoiceSummary = !proximityVoiceEnabled
    ? 'Nearby voice is unavailable in this deployment.'
    : activeProximityConversation
      ? proximityAudioStatus === 'live'
        ? `Microphone on in a ${conversationMembers.length}-person conversation with ${conversationPartners}.`
        : proximityAudioStatus === 'muted'
          ? `Connected to ${conversationMembers.length}-person conversation with ${conversationPartners}; microphone is off.`
          : `In a ${conversationMembers.length}-person conversation with ${conversationPartners}. Turn on your microphone when ready.`
      : latestConversation?.state === 'joining'
        ? 'Nearby group found. Preparing guarded voice…'
        : proximityOptedIn
          ? 'Looking for a nearby coworker. Your microphone is off.'
          : 'Nearby voice is off. Your microphone will stay off until you turn it on.';
  const microphoneEnabled =
    (proximityVoiceEnabled || Boolean(activeVideoCall)) &&
    (proximityAudioStatus === 'live' ||
      (microphoneIntent === participationId &&
        (proximityOptedIn ||
          activeVoiceConversation?.kind === 'meeting' ||
          activeVoiceConversation?.kind === 'video-call') &&
        proximityAudioStatus !== 'error' &&
        proximityAudioStatus !== 'muted'));
  const microphoneHelp =
    !proximityVoiceEnabled && !activeVideoCall
      ? 'Nearby voice is unavailable in this deployment.'
      : activeVideoCall && proximityAudioStatus === 'live'
        ? 'Your call microphone is on.'
        : activeVideoCall && proximityAudioStatus === 'muted'
          ? 'Your call microphone is off. Click to unmute.'
          : permissionState.status === 'requesting'
            ? permissionWaitLong
              ? 'Waiting for browser microphone access. Allow the request in the browser, or cancel and check site permissions in browser and device settings.'
              : 'Waiting for browser microphone access…'
            : permissionState.status === 'error'
              ? permissionState.message
              : proximityAudioError
                ? proximityAudioError
                : proximityAudioStatus === 'connecting'
                  ? proximityAudioStage === 'authorizing'
                    ? 'Authorizing voice…'
                    : proximityAudioStage === 'loading'
                      ? 'Loading voice connection…'
                      : proximityAudioStage === 'capturing'
                        ? permissionWaitLong
                          ? 'Waiting for microphone access or device setup. Allow any browser request, or cancel and check site permissions and connected devices.'
                          : 'Preparing microphone…'
                        : proximityAudioStage === 'connecting'
                          ? 'Connecting to coworker…'
                          : 'Starting microphone…'
                  : proximityAudioStatus === 'error'
                    ? proximityAudioError
                    : proximityAudioStatus === 'reconnecting'
                      ? 'Reconnecting voice…'
                      : proximityAudioStatus === 'live'
                        ? 'Your microphone is on.'
                        : proximityAudioStatus === 'muted'
                          ? activeVoiceConversation
                            ? 'Connected and listening. Your microphone is off; click to unmute.'
                            : microphoneSetup.message ||
                              'Your microphone is muted. Click to unmute.'
                          : activeProximityConversation
                            ? 'Ready to talk. Click the microphone and allow browser access.'
                            : proximityOptedIn
                              ? 'Voice enabled; waiting for a nearby coworker. Your permission check is complete and no microphone audio is being captured.'
                              : microphoneSetup.message ||
                                'Turn on your microphone to enable nearby voice. Coworkers must enable voice and move nearby.';
  const self = snapshot.participants.find(
    (participant) => participant.participationId === ready.participationId,
  );
  const claimableDesk = connected ? availableDeskAt(deskClaims.desks, self?.position) : undefined;
  const ownedDesk = connected
    ? deskClaims.desks.find((desk) => desk.status === 'yours')
    : undefined;

  function claimCurrentDesk(seatId: string) {
    const current = client.getSnapshot();
    if (current.status !== 'connected' || current.ready?.participationId !== ready.participationId)
      return;
    const local = current.snapshot?.participants.find(
      (participant) => participant.participationId === ready.participationId,
    );
    const desk = availableDeskAt(deskClaims.desks, local?.position);
    if (desk?.seatId === seatId) void deskClaims.changeClaim(desk);
  }

  const currentMeetingZone =
    state.meetingZones?.zones.find((zone) => zone.occupancy.includes(ready.participationId)) ??
    null;
  const sceneMeetings = Object.fromEntries(
    (state.meetingZones?.zones ?? [])
      .filter((zone) => zone.zoneId.startsWith('vivo-'))
      .map((zone) => [
        zone.zoneId.slice('vivo-'.length),
        {
          active: zone.occupancy.length > 0,
          locked: zone.meeting?.locked ?? false,
          participants: zone.admittedMembers.length,
        },
      ]),
  );
  const activeMeetingZone = state.meetingZones?.zones.find(
    (zone) => zone.zoneId === activeMeetingConversation?.zoneId,
  );
  const activeMeeting = activeMeetingZone?.meeting;
  const meetingMembers = activeMeetingConversation?.participants ?? [];
  const meetingMediaConnected = ['live', 'muted'].includes(proximityAudioStatus);
  const cameraEnabled = Boolean(localCameraTrack);
  const currentCameraAction =
    cameraAction?.contextKey === activeVoiceContextKey ? cameraAction : null;
  const sharingScreen = meetingScreenShareState.status === 'live';
  const screenSharePending = ['capturing', 'authorizing', 'publishing', 'stopping'].includes(
    meetingScreenShareState.status,
  );
  const screenShareHelp = sharingScreen
    ? 'Stop sharing'
    : screenSharePending
      ? 'Screen sharing is updating…'
      : !desktopScreenShareSupported
        ? 'Open the office in a supported desktop browser to share your screen.'
        : !activeMeetingConversation || !meetingMediaConnected
          ? 'Connect to a room call to share your screen.'
          : activeMeetingPresentation
            ? `${screenPresenterName} is already presenting.`
            : 'Share screen';
  const screenShareDisabled =
    !sharingScreen &&
    (screenSharePending ||
      !desktopScreenShareSupported ||
      !activeMeetingConversation ||
      !meetingMediaConnected ||
      !!activeMeetingPresentation);

  const invitationZoneId = activeMeetingConversation?.zoneId;
  let invitationDisabledReason: string | undefined;
  if (selectedMember) {
    if (!invitationZoneId) {
      invitationDisabledReason = 'Join a meeting to send an invitation.';
    } else if (activeMeeting?.locked) {
      invitationDisabledReason = 'Meeting room is locked.';
    } else if (self?.availability !== 'available') {
      invitationDisabledReason = 'Set your availability to Available to send an invitation.';
    } else if (selectedMember.availability !== 'available') {
      invitationDisabledReason = `${selectedMember.displayName} is unavailable for meeting invitations.`;
    } else if (selectedMember.seatId) {
      invitationDisabledReason = `${selectedMember.displayName} needs to stand up before you can invite them.`;
    } else if (
      meetingMembers.some((member) => member.participationId === selectedMember.participationId)
    ) {
      invitationDisabledReason = `${selectedMember.displayName} is already in your meeting.`;
    } else if (
      state.meetingInvitations.some(
        (invitation) =>
          invitation.senderParticipationId === participationId &&
          invitation.recipientParticipationId === selectedMember.participationId &&
          (invitation.status === 'pending' || invitation.status === 'arriving'),
      )
    ) {
      invitationDisabledReason = `${selectedMember.displayName} already has an active invitation from you.`;
    }
  }

  async function sendMemberInvitation() {
    if (!selectedMember || !invitationZoneId || invitationDisabledReason || invitationPending)
      return;
    const { participationId: recipientId, displayName } = selectedMember;
    setInvitationPending(true);
    setInvitationFeedback(null);
    try {
      await client.inviteToMeeting(recipientId, invitationZoneId);
      setInvitationFeedback({ recipientId, message: `Invitation sent to ${displayName}.` });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      const reason =
        code === 'meeting_locked'
          ? 'The meeting room is locked.'
          : code === 'zone_unavailable' || code === 'conflict'
            ? 'Check that you are still in the meeting and the member is available.'
            : 'Try again shortly.';
      setInvitationFeedback({ recipientId, message: `Could not invite ${displayName}. ${reason}` });
    } finally {
      setInvitationPending(false);
    }
  }

  const meetingMemberNames = meetingMembers.map((participant) =>
    participant.participationId === ready.participationId
      ? `${participant.displayName} (you)`
      : participant.displayName,
  );
  const sceneParticipants: Participant[] = snapshot.participants.map((participant) => ({
    id: participant.participationId,
    speaking: speakingIds.includes(participant.participationId),
    name: participant.displayName,
    color: '#f6c08f',
    avatar: sceneAvatarForAppearance(participant.appearance),
    x: participant.position.x,
    y: participant.position.y,
    facing: participant.facing,
    ...(participant.seatId ? { seatId: participant.seatId } : {}),
    status: participant.availability,
  }));
  const canNavigateOffice = mapId === 'vivo' || Boolean(bootstrap.layout);
  const selectedMemberIsLive = Boolean(selectedMember && selectedMember.availability !== 'away');
  const goToDisabledReason = !connected
    ? 'Join the office to use Go to.'
    : !selectedMemberIsLive
      ? 'Go to is available when this member is online.'
      : !canNavigateOffice
        ? 'Go to is unavailable on this floor plan.'
        : !self || self.availability === 'away'
          ? 'Change your status to online to use Go to.'
          : self.seatId
            ? 'Stand up before using Go to.'
            : '';
  const navigateToSelection =
    selectedMember && navigationTarget?.participantId === selectedMember.participationId
      ? navigationTarget
      : undefined;
  function selectMapMember(id: string, trigger?: HTMLElement | SVGElement | null) {
    if (id === ready.participationId) return;
    if (!snapshot.participants.some((participant) => participant.participationId === id)) return;
    selectionTrigger.current = trigger ?? null;
    setSelectedOfflineMemberId(null);
    setSelectedMemberId(id);
    setMemberActionMessage('');
  }
  function recordNavigationResult(
    id: string,
    result: 'moving' | 'nearby' | 'stopped' | 'unavailable',
  ) {
    if (id !== selectedMemberId) return;
    setMemberActionMessage(
      result === 'moving'
        ? `Moving toward ${selectedMember?.displayName ?? 'member'}…`
        : result === 'nearby'
          ? 'Destination reached.'
          : result === 'stopped'
            ? 'Movement stopped.'
            : 'Go to is unavailable right now.',
    );
  }
  const noOverrides: Overrides = {};
  const connectionMessage = connected
    ? participantCount === 1
      ? '1 person in the office'
      : `${participantCount} people in the office`
    : 'Reconnecting to the office';
  const waveNotice = state.waves
    .filter((wave) => wave.recipientParticipationId === ready.participationId)
    .at(-1);
  const recipientMeetingNotice = state.meetingInvitations
    .filter((invitation) => invitation.recipientParticipationId === participationId)
    .at(-1);
  const senderMeetingNotice = state.meetingInvitations
    .filter((invitation) => invitation.senderParticipationId === participationId)
    .at(-1);
  const incomingVideoCallNotice = [...state.videoCallUpdates]
    .reverse()
    .find((call) => call.targetParticipationId === participationId && call.state === 'ringing');
  const outgoingVideoCallNotice = [...state.videoCallUpdates]
    .reverse()
    .find((call) => call.callerParticipationId === participationId && call.state === 'ringing');
  const currentVideoCallNotice = [...state.videoCallUpdates]
    .reverse()
    .find(
      (call) =>
        [call.callerParticipationId, call.targetParticipationId].includes(participationId ?? '') &&
        (call.state === 'ringing' || call.state === 'accepted'),
    );
  const videoCallBusy = Boolean(currentVideoCallNotice);

  async function startVideoCall(targetParticipationId: string) {
    if (!participationId || !connected || videoCallBusy || videoCallActionPending) return;
    const callId = crypto.randomUUID();
    setVideoCallMediaConsent(callId);
    setVideoCallCameraEnabled(true);
    setVideoCallActionPending(true);
    setMemberActionMessage('Calling…');
    try {
      await client.startVideoCall(targetParticipationId, callId);
      setMemberActionMessage('Waiting for them to accept your video call.');
    } catch (error) {
      setVideoCallMediaConsent(null);
      setMemberActionMessage(
        error instanceof Error
          ? `Could not start the video call (${error.message}).`
          : 'Could not start the video call.',
      );
    } finally {
      setVideoCallActionPending(false);
    }
  }

  async function respondToVideoCall(callId: string, decision: 'accept' | 'decline') {
    if (decision === 'accept') {
      setVideoCallMediaConsent(callId);
      setVideoCallCameraEnabled(true);
    }
    try {
      await client.respondToVideoCall(callId, decision);
    } catch (error) {
      if (decision === 'accept') setVideoCallMediaConsent(null);
      setOfficeActionError(
        error instanceof Error
          ? `Could not respond to the video call (${error.message}).`
          : 'Could not respond to the video call.',
      );
    }
  }

  async function endCurrentVideoCall() {
    const call = currentVideoCallNotice;
    if (!call) return;
    setVideoCallMediaConsent(null);
    setVideoCallCameraEnabled(false);
    await proximityAudio.current?.setCameraEnabled(false);
    await proximityAudio.current?.setMicrophoneEnabled(false);
    await client.endVideoCall(call.callId).catch((error: unknown) => {
      setOfficeActionError(
        error instanceof Error
          ? `Could not end the video call (${error.message}).`
          : 'Could not end the video call.',
      );
    });
  }

  async function toggleVideoCallCamera() {
    const session = proximityAudio.current;
    if (!activeVideoCall || !session) return;
    const next = !videoCallCameraEnabled;
    await session.setCameraEnabled(next);
    setVideoCallCameraEnabled(session.isCameraEnabled());
  }

  const roomAccessControls = connected && state.roomAccess && (
    <RoomAccessControls
      key={ready.participationId}
      participationId={ready.participationId}
      rooms={state.roomAccess.rooms}
      entries={state.roomEntries}
      ownedRoomItems={state.temporaryRoomItems?.rooms.find(
        ({ seatId }) => seatId === ownedDesk?.seatId,
      )}
      client={client}
    />
  );

  return (
    <div
      className={`app-shell office-shell${sidebarOpen ? '' : ' is-sidebar-collapsed'}`}
      data-workspace-id={detail.id}
    >
      <a className="skip-link" href="#office-map">
        Skip to office map
      </a>
      {waveNotice && (
        <div
          key={waveNotice.eventId}
          data-wave-id={waveNotice.eventId}
          className="office-wave-toast"
          role="status"
          aria-live="polite"
        >
          {waveNotice.senderName} waved to you.
        </div>
      )}
      {incomingVideoCallNotice && (
        <div
          className="office-wave-toast office-video-call-notice"
          role="alert"
          aria-live="assertive"
        >
          <span>{incomingVideoCallNotice.callerDisplayName} is calling you.</span>
          <button
            className="dashboard-secondary"
            type="button"
            onClick={() => void respondToVideoCall(incomingVideoCallNotice.callId, 'accept')}
          >
            Accept with camera and microphone
          </button>
          <button
            className="dashboard-secondary"
            type="button"
            onClick={() => void respondToVideoCall(incomingVideoCallNotice.callId, 'decline')}
          >
            Decline
          </button>
        </div>
      )}
      {outgoingVideoCallNotice && (
        <div className="office-wave-toast" role="status" aria-live="polite">
          Calling {outgoingVideoCallNotice.targetDisplayName}…
          <button
            className="dashboard-secondary"
            type="button"
            onClick={() => void client.endVideoCall(outgoingVideoCallNotice.callId)}
          >
            Cancel call
          </button>
        </div>
      )}
      {meetingRouteMessage && (
        <div className="office-wave-toast" role="status">
          {meetingRouteMessage}{' '}
          <button type="button" onClick={() => setMeetingRouteMessage('')}>
            Dismiss
          </button>
        </div>
      )}
      {recipientMeetingNotice && (
        <div className="office-wave-toast" role="status" aria-live="polite">
          {recipientMeetingNotice.status === 'pending'
            ? `${recipientMeetingNotice.senderDisplayName} invited you to ${recipientMeetingNotice.zoneLabel}.`
            : recipientMeetingNotice.status === 'arriving'
              ? `Walking to ${recipientMeetingNotice.zoneLabel}…`
              : recipientMeetingNotice.status === 'joined'
                ? `You arrived at ${recipientMeetingNotice.zoneLabel}.`
                : recipientMeetingNotice.reason === 'meeting_locked'
                  ? 'Meeting room is locked'
                  : recipientMeetingNotice.reason === 'obstructed'
                    ? 'The meeting route was interrupted.'
                    : recipientMeetingNotice.reason === 'destination_full'
                      ? 'The meeting room is full.'
                      : recipientMeetingNotice.reason === 'destination_unavailable'
                        ? 'The meeting room is unavailable.'
                        : recipientMeetingNotice.status === 'expired'
                          ? 'The meeting invitation expired.'
                          : recipientMeetingNotice.status === 'declined'
                            ? 'The meeting invitation was declined.'
                            : 'The meeting invitation ended.'}
          {recipientMeetingNotice.status === 'pending' && (
            <span className="meeting-invitation-actions">
              <button
                type="button"
                onClick={() =>
                  void runOfficeAction(() =>
                    client.respondToMeetingInvitation(
                      recipientMeetingNotice.invitationId,
                      'accept',
                    ),
                  )
                }
              >
                Accept
              </button>
              <button
                type="button"
                onClick={() =>
                  void runOfficeAction(() =>
                    client.respondToMeetingInvitation(
                      recipientMeetingNotice.invitationId,
                      'decline',
                    ),
                  )
                }
              >
                Decline
              </button>
            </span>
          )}
        </div>
      )}
      <nav className="rail" aria-label="Office navigation">
        <div className="brand" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
        <div className="rail-main">
          <button
            type="button"
            className="sidebar-toggle-rail"
            aria-label={sidebarOpen ? 'Close member sidebar' : 'Open member sidebar'}
            aria-expanded={sidebarOpen}
            aria-controls="office-member-sidebar"
            onClick={() => setSidebarOpen((open) => !open)}
          >
            {sidebarOpen ? (
              <PanelLeftClose size={20} aria-hidden="true" />
            ) : (
              <PanelLeftOpen size={20} aria-hidden="true" />
            )}
          </button>
          <AppLink
            to={officePath(detail.id, detail.officeId, 'office')}
            className={`nav-item${section === 'office' ? ' current' : ''}`}

            aria-label="Office"
            aria-current={section === 'office' ? 'page' : undefined}
            title="Office"
            onNavigate={() => setSection('office')}
          >
            <MapIcon size={22} />
          </AppLink>
          <AppLink
            to={officePath(detail.id, detail.officeId, 'chat')}
            className={`nav-item${section === 'chat' ? ' current' : ''}`}

            aria-label="Messages"
            aria-current={section === 'chat' ? 'page' : undefined}
            title="Messages"
            onNavigate={() => setSection('chat')}
          >
            <MessageCircle size={22} />
          </AppLink>
          <AppLink
            to={officePath(detail.id, detail.officeId, 'calendar')}
            className={`nav-item${section === 'calendar' ? ' current' : ''}`}

            aria-label="Calendar"
            aria-current={section === 'calendar' ? 'page' : undefined}
            title="Calendar"
            onNavigate={() => setSection('calendar')}
          >
            <CalendarDays size={22} />
          </AppLink>
          <AppLink
            to={officePath(detail.id, detail.officeId, 'activity')}
            className={`nav-item${section === 'activity' ? ' current' : ''}`}

            aria-label="Activity"
            aria-current={section === 'activity' ? 'page' : undefined}
            title="Activity"
            onNavigate={() => setSection('activity')}
          >
            <Bell size={22} />
          </AppLink>
        </div>
        <div className="rail-bottom">
          <AppLink
            to={companySettingsPath(detail.id)}
            className="nav-item"
            aria-label="Space settings"
            title="Space settings"
          >
            <Settings2 size={19} />
          </AppLink>
          {(detail.role === 'owner' || detail.role === 'admin') && (
            <AppLink
              to={officePath(detail.id, detail.officeId, 'invitations')}
              className={`nav-item${section === 'invitations' ? ' current' : ''}`}

              aria-label="Invite people"
              aria-current={section === 'invitations' ? 'page' : undefined}
              title="Invite people"
              onNavigate={() => setSection('invitations')}
            >
              <UserPlus size={22} />
            </AppLink>
          )}
          <AppLink
            to="/companies"
            className="icon-button"
            aria-label="Back to companies"
            title="Back to companies"
            onNavigate={onBack}
          >
            <ArrowLeft size={19} />
          </AppLink>
          <AppLink
            to="/account/security"
            className="icon-button"
            aria-label="Account security"
            title="Account security"
            onNavigate={onOpenSecurity}
          >
            <Settings2 size={19} />
          </AppLink>
        </div>
      </nav>

      <div className="workspace">
        <aside
          id="office-member-sidebar"
          className="side-panel panel-people office-shell-sidebar"
          aria-label="Office details"
          aria-hidden={!sidebarOpen}
        >
          <div className="panel-heading">
            <h1 id="company-office-preview-title" ref={titleRef} tabIndex={-1}>
              {detail.name}
            </h1>
            <button
              type="button"
              className="office-sidebar-close"
              aria-label="Close member sidebar"
              aria-expanded={sidebarOpen}
              aria-controls="office-member-sidebar"
              onClick={() => setSidebarOpen(false)}
            >
              <PanelLeftClose size={18} aria-hidden="true" />
            </button>
          </div>

          {section === 'office' ? (
            <>
              <div className="floor-selector">
                <LayoutGrid size={15} />
                <span>Floor 1</span>
                <span className="office-floor-map-name">{mapName}</span>
              </div>
              <p className="office-sidebar-summary">
                Choose a room on the map and talk with your team.
              </p>
            </>
          ) : section === 'invitations' ? (
            <div className="office-nav-placeholder">
              <strong>Invite people</strong>
              <p>Invite coworkers to {detail.name} and manage pending invitations.</p>
              <AppLink
                to={officePath(detail.id, detail.officeId, 'office')}
                className="dashboard-secondary"

                onNavigate={() => setSection('office')}
              >
                Return to office
              </AppLink>
            </div>
          ) : section === 'chat' ? (
            <SpaceChatNavigation chat={chat} selfId={account.id} />
          ) : (
            <div className="office-nav-placeholder">
              <strong>{section === 'calendar' ? 'Calendar' : 'Activity'}</strong>
              <p>
                {section === 'calendar'
                  ? 'Calendar events are not connected to a company API yet.'
                  : 'Company activity is not connected to an activity feed yet.'}
              </p>
            </div>
          )}

          {section === 'office' && (
            <WorkspacePeopleDirectory
              client={client}
              members={workspaceMembers}
              meetingParticipationIds={meetingParticipationIds}
              selfId={account.id}
              selectedUserId={selectedDirectoryUserId}
              loading={workspaceMembersLoading}
              error={workspaceMembersError}
              onRetry={retryMemberDirectory}
              onSelectOnline={selectOnlineMember}
              onSelectOffline={selectOfflineMember}
            />
          )}

          {section === 'office' && connected && state.snapshot && self ? (
            <div className="office-world-controls" role="group" aria-label="Office controls">
              <div role="group" aria-labelledby="office-availability-title">
                <h3 id="office-availability-title">Your availability</h3>
                <div className="office-world-control-row">
                  {(['available', 'busy', 'away'] as const).map((availability) => (
                    <button
                      key={availability}
                      className="dashboard-secondary"
                      type="button"
                      aria-pressed={self.availability === availability}
                      disabled={officeActionPending || self.availability === availability}
                      onClick={() =>
                        void runOfficeAction(() => client.setAvailability(availability))
                      }
                    >
                      {availability[0]?.toUpperCase()}
                      {availability.slice(1)}
                    </button>
                  ))}
                </div>
              </div>
              <div role="group" aria-labelledby="office-proximity-title">
                <h3 id="office-proximity-title">Nearby voice</h3>
                {proximityVoiceEnabled ? (
                  <p className="office-voice-help">
                    Opt in to join a nearby group conversation with up to six coworkers. Joining
                    never turns on your microphone by itself.
                  </p>
                ) : (
                  <p className="office-voice-help" role="status">
                    Nearby voice is unavailable in this deployment.
                  </p>
                )}
                <div className="office-world-control-row">
                  {proximityVoiceEnabled && (
                    <button
                      className="dashboard-secondary"
                      type="button"
                      aria-pressed={proximityOptedIn}
                      disabled={proximityPending || !!activeMeetingConversation}
                      onClick={() => void changeProximityOptIn()}
                    >
                      {proximityPending
                        ? 'Updating…'
                        : proximityOptedIn
                          ? 'Opt out of nearby voice'
                          : 'Opt in to nearby voice'}
                    </button>
                  )}
                  {activeMeetingConversation && (
                    <span className="office-voice-help" role="status">
                      Leave the meeting before opting into nearby voice.
                    </span>
                  )}
                  {activeProximityConversation && (
                    <button
                      className="dashboard-secondary"
                      type="button"
                      disabled={proximityPending || officeActionPending}
                      onClick={() => void leaveProximityConversation()}
                    >
                      Leave conversation
                    </button>
                  )}
                </div>
                <p className="office-voice-status" role="status" aria-live="polite">
                  {nearbyVoiceSummary}
                </p>
                {activeProximityConversation && (
                  <p className="office-voice-members" aria-label="Conversation participants">
                    {conversationMembers.length} participants: {conversationMemberNames.join(', ')}
                  </p>
                )}
                {activeProximityConversation && activeProximityPresentation && (
                  <MeetingScreenShareViewer
                    presentation={activeProximityPresentation}
                    presenterName={screenPresenterName}
                    remoteScreenShares={remoteScreenShares}
                    onFirstFrame={reportMeetingScreenShareFirstFrame}
                  />
                )}
                {activeProximityConversation &&
                  screenSharingEnabled &&
                  desktopScreenShareSupported && (
                    <div className="office-world-control-row">
                      <button
                        className="dashboard-secondary"
                        type="button"
                        disabled={
                          !['live', 'muted'].includes(proximityAudioStatus) ||
                          !['idle', 'error'].includes(meetingScreenShareState.status) ||
                          activeProximityPresentation !== null
                        }
                        onClick={startMeetingScreenShare}
                      >
                        <MonitorUp size={16} aria-hidden="true" />{' '}
                        {meetingScreenShareState.status === 'error'
                          ? 'Try sharing again'
                          : 'Share screen'}
                      </button>
                      {meetingScreenShareState.status === 'live' &&
                        activeProximityPresentation?.presenterParticipationId ===
                          participationId && (
                          <button
                            className="dashboard-secondary"
                            type="button"
                            onClick={() => void meetingScreenShare.stop()}
                          >
                            Stop sharing
                          </button>
                        )}
                    </div>
                  )}
                {activeProximityConversation && meetingScreenShareState.message && (
                  <p className="office-action-error" role="alert">
                    {meetingScreenShareState.message}
                  </p>
                )}
                {proximityAudioError && (
                  <p className="office-action-error" role="alert">
                    {proximityAudioError}
                  </p>
                )}
              </div>
              <div role="group" aria-labelledby="office-meeting-title">
                <h3 id="office-meeting-title">Meeting room</h3>
                {activeMeetingConversation ? (
                  <>
                    <p className="office-voice-help">
                      In {currentMeetingZone?.label ?? 'a shared office'} · {meetingMembers.length}/
                      {state.meetingZones?.zones.find(
                        (zone) => zone.zoneId === activeMeetingConversation.zoneId,
                      )?.capacity ?? OFFICE_LIMITS.maxMeetingParticipants}{' '}
                      participants
                    </p>
                    <p className="office-voice-members" aria-label="Meeting participants">
                      {meetingMemberNames.join(', ')}
                    </p>
                    {activeMeeting?.locked && <p role="status">Meeting room is locked</p>}
                    {activeMeeting?.hostActive &&
                      activeMeeting.hostParticipationId === ready.participationId && (
                        <button
                          className="dashboard-secondary"
                          type="button"
                          disabled={officeActionPending}
                          onClick={() =>
                            void runOfficeAction(() =>
                              client.setMeetingLock(
                                activeMeeting.conversationId,
                                !activeMeeting.locked,
                                activeMeeting.lockVersion,
                              ),
                            )
                          }
                        >
                          {activeMeeting.locked ? 'Unlock meeting room' : 'Lock meeting room'}
                        </button>
                      )}
                    {activeMeeting && (
                      <button
                        className="dashboard-secondary"
                        type="button"
                        disabled={officeActionPending}
                        onClick={() => void leaveMeetingConversation()}
                      >
                        Leave meeting
                      </button>
                    )}
                  </>
                ) : latestMeeting?.state === 'joining' ? (
                  <p className="office-voice-help" role="status">
                    Preparing secured meeting audio…
                  </p>
                ) : currentMeetingZone ? (
                  <>
                    {currentMeetingZone.meeting?.locked ? (
                      <p role="status">Meeting room is locked</p>
                    ) : (
                      <p className="office-voice-help">
                        You are inside {currentMeetingZone.label}. Joining is explicit; your
                        microphone stays off until you turn it on.
                      </p>
                    )}
                    <button
                      className="dashboard-secondary"
                      type="button"
                      disabled={officeActionPending || !!activeProximityConversation}
                      onClick={() => void joinMeeting(currentMeetingZone.zoneId)}
                    >
                      {officeActionPending ? 'Joining…' : 'Join meeting'}
                    </button>
                  </>
                ) : (
                  <p className="office-voice-help">
                    Move inside a meeting room to join its group call.
                  </p>
                )}
                {activeProximityConversation && !activeMeetingConversation && (
                  <p className="office-voice-help" role="status">
                    Leave your nearby conversation before joining a meeting.
                  </p>
                )}
                {officeActionError && (
                  <p className="office-action-error" role="alert">
                    {officeActionError}
                  </p>
                )}
                {senderMeetingNotice?.reason === 'meeting_locked' && (
                  <p role="status">Invitation cancelled. Meeting room is locked</p>
                )}
                {senderMeetingNotice &&
                  ['pending', 'arriving'].includes(senderMeetingNotice.status) && (
                    <p className="office-voice-status" role="status">
                      Invitation {senderMeetingNotice.status}:{' '}
                      {senderMeetingNotice.recipientDisplayName}{' '}
                      <button
                        type="button"
                        onClick={() =>
                          void client
                            .cancelMeetingInvitation(senderMeetingNotice.invitationId)
                            .catch(() =>
                              setOfficeActionError('Could not cancel meeting invitation.'),
                            )
                        }
                      >
                        Cancel
                      </button>
                    </p>
                  )}
              </div>
              {(mapId === 'commons' || bootstrap.layout) && (
                <div role="group" aria-labelledby="office-seats-title">
                  <h3 id="office-seats-title">Seats</h3>
                  <div className="office-world-control-row">
                    {self.seatId ? (
                      <button
                        className="dashboard-secondary"
                        type="button"
                        disabled={officeActionPending}
                        onClick={() => void runOfficeAction(() => client.stand())}
                      >
                        Stand up
                      </button>
                    ) : (
                      state.snapshot.seats
                        .filter((seat) => seat.occupantParticipationId === null)
                        .map((seat) => (
                          <button
                            className="dashboard-secondary"
                            type="button"
                            key={seat.seatId}
                            disabled={officeActionPending}
                            onClick={() => void runOfficeAction(() => client.sit(seat.seatId))}
                          >
                            Sit · {seat.seatId}
                          </button>
                        ))
                    )}
                  </div>
                </div>
              )}
              <p className="office-scene-help">
                {canNavigateOffice
                  ? 'Use the arrow keys or WASD to move. Click a chair or press E to sit.'
                  : 'Use the arrow keys or WASD to move. Choose an available seat here.'}
              </p>
              {officeActionError && (
                <p className="office-action-error" role="alert">
                  {officeActionError}
                </p>
              )}
            </div>
          ) : section === 'office' ? (
            <p className="empty-small">
              {keepOfficeShell
                ? 'Office controls are paused while your connection is restored.'
                : 'Enter the office to update your status or use a seat.'}
            </p>
          ) : null}

          <div className="sidebar-foot">
            <span className={`connection ${connected ? 'connected' : ''}`}>
              <i />
              {connected
                ? 'Connected'
                : keepOfficeShell
                  ? 'Reconnecting…'
                  : state.status === 'connecting'
                    ? 'Connecting…'
                    : 'Not connected'}
            </span>
            <span>{mapName}</span>
            {!connected && keepOfficeShell && reconnectState.exhausted && (
              <button
                className="office-reconnect-button"
                type="button"
                onClick={() => reconnectSupervisor.retryNow()}
              >
                Retry
              </button>
            )}
          </div>
        </aside>

        <main
          ref={officeMapRef}
          id="office-map"
          className={`map-area office-shell-map${section === 'chat' ? ' is-chat-view' : ''}`}
          tabIndex={-1}
          aria-label={
            section === 'office'
              ? meetingView
                ? `OpenOfficeForAll ${mapName} meeting`
                : `OpenOfficeForAll ${mapName} office map`
              : section === 'chat'
                ? 'Office messages'
                : section === 'invitations'
                  ? 'Invite people'
                  : section === 'calendar'
                    ? 'Office calendar'
                    : 'Office activity'
          }
        >
          <div
            ref={remoteAudioContainer}
            className="office-proximity-audio-output"
            aria-hidden="true"
          />
          {activeVideoCall && (
            <section className="office-video-call" aria-label="Active video call">
              <header className="office-video-call-heading">
                <strong>
                  Video call with{' '}
                  {activeVideoCall.participants.find(
                    (person) => person.participationId !== ready.participationId,
                  )?.displayName ?? 'your coworker'}
                </strong>
                <span role="status" aria-live="polite">
                  {proximityAudioStatus === 'live' || proximityAudioStatus === 'muted'
                    ? 'Connected'
                    : 'Connecting…'}
                </span>
              </header>
              <div className="office-video-call-tiles">
                <VideoCallTrackView track={localCameraTrack} label="Your camera" muted />
                {remoteVideoTracks
                  .filter((remote) =>
                    activeVideoCall.participants.some(
                      (person) =>
                        person.participationId === remote.identity &&
                        person.participationId !== ready.participationId,
                    ),
                  )
                  .map((remote) => (
                    <VideoCallTrackView
                      key={remote.identity}
                      track={remote.track}
                      label={`${activeVideoCall.participants.find((person) => person.participationId === remote.identity)?.displayName ?? 'Coworker'} camera`}
                      trackMuted={remote.muted}
                    />
                  ))}
                {remoteVideoTracks.length === 0 && (
                  <p className="office-voice-help" role="status">
                    Waiting for the other participant’s camera…
                  </p>
                )}
              </div>
              <div className="office-video-call-controls">
                <button
                  className="dashboard-secondary"
                  type="button"
                  aria-pressed={videoCallCameraEnabled}
                  disabled={!['live', 'muted'].includes(proximityAudioStatus)}
                  onClick={() => void toggleVideoCallCamera()}
                >
                  {videoCallCameraEnabled ? 'Turn camera off' : 'Turn camera on'}
                </button>
                <button
                  className="dashboard-secondary"
                  type="button"
                  onClick={() => void endCurrentVideoCall()}
                >
                  End call
                </button>
              </div>
            </section>
          )}
          {section === 'office' &&
            connected &&
            !meetingView &&
            selectedMember &&
            typeof document !== 'undefined' &&
            createPortal(
              <section
                ref={memberCardRef}
                className="member-actions-card"
                role="dialog"
                aria-label="Member actions"
                aria-modal="false"
                onClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <div className="member-actions-header">
                  <span className="member-actions-avatar" aria-hidden="true">
                    {selectedMember.displayName.trim().charAt(0).toUpperCase() || '?'}
                  </span>
                  <div className="member-actions-identity">
                    <strong>{selectedMember.displayName}</strong>
                    <span className="member-actions-status">
                      <i className={selectedMemberIsLive ? 'is-online' : ''} />
                      {selectedMemberIsLive ? 'Online' : 'Away'}
                    </span>
                  </div>
                  <button
                    className="member-actions-close"
                    type="button"
                    aria-label="Close member actions"
                    onClick={() => closeMemberCard()}
                  >
                    <X size={18} />
                  </button>
                </div>
                <div className="member-actions-buttons">
                  {!activeMeetingConversation && !videoCallBusy && (
                    <button
                      type="button"
                      className="dashboard-secondary"
                      disabled={!selectedMemberIsLive || videoCallActionPending}
                      onClick={() => void startVideoCall(selectedMember.participationId)}
                    >
                      Call with video
                    </button>
                  )}
                  <button
                    type="button"
                    className="member-action-wave"
                    aria-label={`Wave to ${selectedMember.displayName}`}
                    title="Wave"
                    aria-busy={wavePending}
                    disabled={!connected || !selectedMemberIsLive || wavePending}
                    onClick={() => {
                      const latest = client.getSnapshot();
                      const target = latest.snapshot?.participants.find(
                        (participant) =>
                          participant.participationId === selectedMember.participationId,
                      );
                      if (!connected || !target || target.availability === 'away') {
                        setMemberActionMessage(
                          `${selectedMember.displayName} is no longer online.`,
                        );
                        closeMemberCard(false);
                        return;
                      }
                      setWavePending(true);
                      setMemberActionMessage('');
                      void client
                        .wave(target.participationId)
                        .catch((error: unknown) => {
                          setMemberActionMessage(
                            error instanceof Error && error.message === 'conflict'
                              ? `${selectedMember.displayName} is no longer online.`
                              : 'Could not send the wave. Try again shortly.',
                          );
                        })
                        .finally(() => setWavePending(false));
                    }}
                  >
                    <Hand size={23} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="member-action-go"
                    disabled={
                      !connected ||
                      !selectedMemberIsLive ||
                      !self ||
                      Boolean(self.seatId) ||
                      self.availability === 'away' ||
                      !canNavigateOffice
                    }
                    onClick={() => {
                      const latest = client.getSnapshot().snapshot;
                      const target = latest?.participants.find(
                        (participant) =>
                          participant.participationId === selectedMember.participationId,
                      );
                      if (
                        !connected ||
                        !target ||
                        target.availability === 'away' ||
                        !self ||
                        self.seatId ||
                        self.availability === 'away'
                      ) {
                        setMemberActionMessage('Go to is unavailable right now.');
                        return;
                      }
                      officeMapRef.current?.focus({ preventScroll: true });
                      setNavigationTarget({
                        ...target.position,
                        participantId: target.participationId,
                        nonce: ++navigationNonce.current,
                      });
                      setMemberActionMessage(`Finding a path to ${target.displayName}…`);
                    }}
                  >
                    Go to
                  </button>
                  <button
                    type="button"
                    className="dashboard-secondary"
                    aria-describedby={
                      invitationDisabledReason ? 'member-invitation-reason' : undefined
                    }
                    aria-busy={invitationPending}
                    disabled={Boolean(invitationDisabledReason) || invitationPending}
                    onClick={() => void sendMemberInvitation()}
                  >
                    {invitationPending ? 'Sending…' : 'Invitation'}
                  </button>
                </div>
                {invitationDisabledReason && (
                  <p id="member-invitation-reason" className="member-actions-message">
                    {invitationDisabledReason}
                  </p>
                )}
                {invitationFeedback?.recipientId === selectedMember.participationId && (
                  <p className="member-actions-message" role="status">
                    {invitationFeedback.message}
                  </p>
                )}
                {(memberActionMessage || goToDisabledReason) && (
                  <p className="member-actions-message" role="status" aria-live="polite">
                    {memberActionMessage || goToDisabledReason}
                  </p>
                )}
              </section>,
              document.body,
            )}
          {section === 'office' &&
            selectedOfflineMember &&
            !selectedMember &&
            typeof document !== 'undefined' &&
            createPortal(
              <section
                ref={memberCardRef}
                className="member-actions-card"
                role="dialog"
                aria-label="Member actions"
                aria-modal="false"
                onClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <div className="member-actions-header">
                  <span className="member-actions-avatar" aria-hidden="true">
                    {selectedOfflineMember.displayName.trim().charAt(0).toUpperCase() || '?'}
                  </span>
                  <div className="member-actions-identity">
                    <strong>{selectedOfflineMember.displayName}</strong>
                    <span className="member-actions-status">
                      <i />
                      Offline
                    </span>
                  </div>
                  <button
                    className="member-actions-close"
                    type="button"
                    aria-label="Close member actions"
                    onClick={() => closeMemberCard()}
                  >
                    <X size={18} />
                  </button>
                </div>
                <p className="member-actions-message">This person is offline.</p>
              </section>,
              document.body,
            )}
          {section === 'office' ? (
            <>
              <div className="office-map-heading">
                <strong>{connected ? `Live ${mapName} office` : `${mapName} office`}</strong>
                <span className="office-preview-badge">{connected ? 'Live' : 'Read only'}</span>
                {sharedMeeting && (
                  <div className="office-view-switch" role="group" aria-label="Office view">
                    <button
                      type="button"
                      aria-pressed={!meetingView}
                      onClick={() => setMeetingViewId(null)}
                    >
                      <MapIcon size={15} aria-hidden="true" /> Map
                    </button>
                    <button
                      type="button"
                      aria-pressed={meetingView}
                      onClick={() => {
                        if (meetingView) return;
                        client.move(0, 0);
                        closeMemberCard(false);
                        setSelectedOfflineMemberId(null);
                        setMeetingViewId(sharedMeeting.conversationId);
                      }}
                    >
                      <LayoutGrid size={15} aria-hidden="true" /> Meeting
                    </button>
                  </div>
                )}
                {!meetingView && ownedDesk && (
                  <button
                    className="dashboard-secondary"
                    type="button"
                    disabled={deskClaims.pending}
                    onClick={() => void deskClaims.changeClaim(ownedDesk)}
                  >
                    Release desk
                  </button>
                )}
              </div>
              <div
                className="office-map-stage"
                inert={meetingView}
                aria-hidden={meetingView || undefined}
              >
                {mapId === 'vivo' && roomAccessControls}
                {mapId === 'vivo' ? (
                  <VivoScene
                    participants={sceneParticipants}
                    selfId={connected ? ready.participationId : null}
                    objects={[]}
                    zoom={zoom}
                    simplified={false}
                    editItem={null}
                    selectedObject={null}
                    editorOpen={false}
                    overrides={noOverrides}
                    authoritativeMovement
                    authoritativeRevision={{
                      epoch: snapshot.officeEpoch,
                      version: snapshot.stateVersion,
                    }}
                    onMove={() => {}}
                    onMovementIntent={(dx, dy) => {
                      if (!meetingView) client.move(dx, dy);
                    }}
                    onPlace={() => {}}
                    onSelect={selectMapMember}
                    navigationTarget={navigateToSelection}
                    onNavigationResult={recordNavigationResult}
                    onSelectObject={() => {}}
                    onMoveObject={() => {}}
                    onRemove={() => {}}
                    onSit={(seatId) => {
                      if (!meetingView) void runOfficeAction(() => client.sit(seatId));
                    }}
                    onStand={() => {
                      if (!meetingView) void runOfficeAction(() => client.stand());
                    }}
                    meetings={sceneMeetings}
                    roomEntryRequestId={
                      state.roomEntries.find(
                        ({ audience, status }) => audience === 'requester' && status === 'pending',
                      )?.requestId
                    }
                    onMeetingLocked={() => setMeetingRouteMessage('Meeting room is locked')}
                    currentMeetingZone={currentMeetingZone}
                    conversationAreas={state.conversationAreas?.areas ?? []}
                    areaNames={{}}
                    personalDesks={deskClaims.desks}
                    onZoom={setZoom}
                    onAreaClick={() => {}}
                  />
                ) : connected && state.bootstrap && state.ready && state.snapshot ? (
                  <Suspense fallback={<p role="status">Loading office map…</p>}>
                    <LiveCommonsScene
                      bootstrap={state.bootstrap}
                      snapshot={state.snapshot}
                      speakingIds={speakingIds}
                      localParticipationId={state.ready.participationId}
                      onMovement={(dx, dy, waypoint) => {
                        if (!meetingView) client.move(dx, dy, waypoint);
                      }}
                      conversationAreas={state.conversationAreas?.areas ?? []}
                      meetingZones={state.meetingZones?.zones ?? []}
                      roomAccess={state.roomAccess}
                      roomAccessControls={roomAccessControls}
                      temporaryRoomItems={state.temporaryRoomItems}
                      roomEntry={state.roomEntries.find(({ audience }) => audience === 'requester')}
                      personalDesks={deskClaims.desks}
                      currentMeetingZone={currentMeetingZone}
                      navigationTarget={navigateToSelection}
                      actions={{
                        onSelect: selectMapMember,
                        onNavigationResult: recordNavigationResult,
                        onSit: (seatId) => {
                          if (!meetingView) void runOfficeAction(() => client.sit(seatId));
                        },
                        onStand: () => {
                          if (!meetingView) void runOfficeAction(() => client.stand());
                        },
                      }}
                    />
                  </Suspense>
                ) : (
                  <Suspense fallback={<p role="status">Loading office map…</p>}>
                    <CommonsScene />
                  </Suspense>
                )}
              </div>
              {(meetingView || activeMeetingPresentation) && (
                <div
                  className={`office-call-stage ${meetingView ? 'is-meeting' : 'is-map'}${activeMeetingPresentation ? ' has-presentation' : ''}`}
                >
                  {activeMeetingPresentation && (
                    <MeetingScreenShareViewer
                      key={activeMeetingPresentation.shareId}
                      presentation={activeMeetingPresentation}
                      presenterName={screenPresenterName}
                      remoteScreenShares={remoteScreenShares}
                      localPresenter={
                        activeMeetingPresentation.presenterParticipationId === participationId
                      }
                      localStream={
                        activeMeetingPresentation.presenterParticipationId === participationId
                          ? meetingScreenShare.getLocalStream()
                          : null
                      }
                      onFirstFrame={reportMeetingScreenShareFirstFrame}
                    />
                  )}
                  {meetingView && (
                    <OfficeMeetingView
                      participants={sharedMeeting.participants}
                      localId={ready.participationId}
                      speakingIds={speakingIds}
                      localCameraTrack={localCameraTrack}
                      remoteVideoTracks={remoteVideoTracks}
                    />
                  )}
                </div>
              )}
              {!meetingView && (
                <div className="office-desk-popup">
                  {claimableDesk && (
                    <div
                      className="office-desk-prompt"
                      role="group"
                      aria-label={claimableDesk.label}
                    >
                      <strong>{claimableDesk.label}</strong>
                      <button
                        className="dashboard-secondary office-desk-claim"
                        type="button"
                        disabled={deskClaims.pending}
                        onClick={() => claimCurrentDesk(claimableDesk.seatId)}
                      >
                        Claim desk
                      </button>
                    </div>
                  )}
                  {connected && deskClaims.refreshFailed && (
                    <div className="office-desk-prompt">
                      <span role="status">Could not load desk availability.</span>
                      <button
                        className="dashboard-secondary"
                        type="button"
                        onClick={deskClaims.retryRefresh}
                      >
                        Retry desk availability
                      </button>
                    </div>
                  )}
                  <div className="office-desk-feedback" role="status">
                    {connected && deskClaims.message}
                  </div>
                </div>
              )}
              <div
                className="controlbar office-controlbar"
                role="group"
                aria-label="Office connection controls"
              >
                <span
                  className={`status-dot ${connected ? 'available' : 'away'}`}
                  aria-hidden="true"
                />
                <span className="office-control-status" role="status" aria-live="polite">
                  <span>{connectionMessage}</span>
                  <small>
                    {connected
                      ? meetingView
                        ? 'Meeting view'
                        : 'Use arrow keys or WASD to move.'
                      : 'Interactions are paused while your office connection is restored.'}
                  </small>
                  {connected && (
                    <small id="office-microphone-help" className="office-microphone-help">
                      {microphoneHelp}
                    </small>
                  )}
                </span>
                <span className="control-separator" />
                {connected ? (
                  <>
                    {audioPlaybackBlocked && (
                      <button
                        className="media-control muted"
                        type="button"
                        aria-label="Enable speaker audio"
                        title="Your browser blocked sound. Click to hear your coworkers."
                        onClick={() => void audioPlayback.resume()}
                      >
                        <Volume2 size={19} />
                      </button>
                    )}
                    <button
                      className={`media-control ${microphoneEnabled ? 'enabled' : 'muted'}`}
                      type="button"
                      aria-label={
                        !proximityVoiceEnabled && !activeVideoCall
                          ? 'Nearby voice unavailable in this deployment'
                          : permissionState.status === 'requesting'
                            ? 'Cancel microphone access'
                            : proximityAudioStatus === 'connecting' &&
                                microphoneIntent === participationId
                              ? 'Cancel microphone setup'
                              : activeVideoCall
                                ? microphoneEnabled
                                  ? 'Mute call microphone'
                                  : 'Unmute call microphone'
                                : microphoneEnabled
                                  ? 'Mute proximity microphone'
                                  : proximityAudioStatus === 'muted'
                                    ? 'Unmute proximity microphone'
                                    : 'Activate proximity microphone'
                      }
                      title={microphoneHelp}
                      aria-describedby="office-microphone-help"
                      aria-pressed={microphoneEnabled}
                      disabled={(!proximityVoiceEnabled && !activeVideoCall) || proximityPending}
                      onClick={() => void toggleConversationMicrophone()}
                    >
                      {microphoneEnabled ? <Mic size={19} /> : <MicOff size={19} />}
                    </button>
                    {latestMeeting ? (
                      <button
                        className={`media-control ${cameraEnabled ? 'enabled' : 'muted'}`}
                        type="button"
                        aria-label={
                          cameraEnabled ? 'Turn camera off' : 'Turn camera on in this room'
                        }
                        title={cameraEnabled ? 'Turn camera off' : 'Turn camera on in this room'}
                        aria-pressed={cameraEnabled}
                        aria-busy={currentCameraAction?.pending}
                        disabled={
                          !!currentCameraAction?.pending ||
                          (!cameraEnabled && (!activeMeetingConversation || !meetingMediaConnected))
                        }
                        onClick={() => void toggleMeetingCamera()}
                      >
                        {cameraEnabled ? (
                          <Video size={19} aria-hidden="true" />
                        ) : (
                          <VideoOff size={19} aria-hidden="true" />
                        )}
                      </button>
                    ) : (
                      <LocalCameraControl key={account.id} accountId={account.id} />
                    )}
                    {screenSharingEnabled && !activeProximityConversation && (
                      <button
                        className={`media-control office-share-control ${sharingScreen ? 'enabled' : ''}`}
                        type="button"
                        aria-label={sharingScreen ? 'Stop sharing' : 'Share screen'}
                        aria-pressed={sharingScreen}
                        aria-disabled={screenShareDisabled}
                        aria-description={screenShareDisabled ? screenShareHelp : undefined}
                        aria-busy={screenSharePending}
                        title={screenShareHelp}
                        onClick={() => {
                          if (sharingScreen) void meetingScreenShare.stop();
                          else if (!screenShareDisabled) startMeetingScreenShare();
                        }}
                      >
                        {sharingScreen ? (
                          <MonitorOff size={19} aria-hidden="true" />
                        ) : (
                          <MonitorUp size={19} aria-hidden="true" />
                        )}
                      </button>
                    )}
                    <button
                      className="icon-button leave-meeting"
                      type="button"
                      aria-label="Leave office"
                      title="Leave office"
                      onClick={() =>
                        void meetingScreenShare
                          .stop()
                          .then(() => proximityAudio.current?.stop())
                          .finally(() => {
                            client.close();
                            onNavigatePage?.('entry');
                          })
                      }
                    >
                      <ArrowLeft size={19} />
                    </button>
                  </>
                ) : (
                  <button
                    className="primary enter-button"
                    type="button"
                    disabled={state.status === 'connecting'}
                    onClick={() => void client.connect()}
                  >
                    {state.status === 'connecting' ? 'Connecting…' : 'Enter office'}
                  </button>
                )}
              </div>
              {(screenSharePending ||
                meetingScreenShareState.message ||
                currentCameraAction?.message) && (
                <p
                  className="office-call-feedback"
                  role={
                    meetingScreenShareState.message || currentCameraAction?.message
                      ? 'alert'
                      : 'status'
                  }
                >
                  {meetingScreenShareState.message ||
                    currentCameraAction?.message ||
                    (meetingScreenShareState.status === 'capturing'
                      ? 'Choose a screen, window, or tab to share…'
                      : 'Updating screen sharing…')}
                </p>
              )}
            </>
          ) : section === 'invitations' && (detail.role === 'owner' || detail.role === 'admin') ? (
            <div className="dashboard office-invitations">
              <CompanyInvitationManager
                api={api}
                company={detail}
                mutationPending={mutationPending}
                runMutation={runMutation}
                onUnauthorized={onUnauthorized}
              />
            </div>
          ) : section === 'chat' ? (
            <>
              <SpaceChatView chat={chat} selfId={account.id} />
            </>
          ) : (
            <section className="office-section-placeholder" aria-live="polite">
              <span className="office-placeholder-icon" aria-hidden="true">
                {section === 'calendar' ? <CalendarDays size={24} /> : <Bell size={24} />}
              </span>
              <h2>{section === 'calendar' ? 'Calendar' : 'Activity'}</h2>
              <p>
                {section === 'calendar'
                  ? 'Calendar events are not available until the company calendar API is connected.'
                  : 'Activity notifications are not available until the company activity API is connected.'}
              </p>
              <AppLink
                to={officePath(detail.id, detail.officeId, 'office')}
                className="dashboard-secondary"

                onNavigate={() => setSection('office')}
              >
                Return to office
              </AppLink>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
