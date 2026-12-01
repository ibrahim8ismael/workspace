import { useEffect, useMemo, useRef, useState } from 'react';
import type { SpaceConversation, SpaceMessage } from '@gather/contracts';
import type { ChatMessage, DirectoryUser } from '../../../types';
import { ApiClient, ApiError } from '../../lib/api';
import { messageBelongsTo, mergeSpaceMessages, spaceConversationKey } from './space-chat-state';
const COLORS = ['#7968e6', '#54a98f', '#d18b49', '#6888bf', '#bd6b83'];

type ChatState = {
  request: object | null;
  messages: SpaceMessage[];
  nextCursor: string | undefined;
  loadingOlder: boolean;
  historyError: string;
  loading: boolean;
  available: boolean;
  error: string;
};
const EMPTY: ChatState = {
  request: null,
  messages: [],
  nextCursor: undefined,
  loadingOlder: false,
  historyError: '',
  loading: true,
  available: false,
  error: '',
};

export function useSpaceChat(
  api: ApiClient,
  workspaceId: string,
  officeId: string,
  selfId: string,
  events: Record<string, SpaceMessage[]>,
  connected: boolean,
  onUnauthorized: (notice?: string) => void,
) {
  const [conversation, setConversation] = useState<SpaceConversation>({
    kind: 'channel',
    id: 'general',
  });
  const key = spaceConversationKey(conversation);
  const draftKey = `${workspaceId}:${officeId}:${selfId}:${key}`;
  const realtimeKey =
    conversation.kind === 'channel'
      ? `channel:${conversation.id}`
      : `dm:${[selfId, conversation.userId].sort().join(':')}`;
  const [directoryError, setDirectoryError] = useState(false);
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [loaded, setLoaded] = useState(EMPTY);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(new Map<string, { text: string; id: string }>());
  const sending = useRef(new Set<string>());
  const historyRequest = useRef<AbortController | null>(null);
  const unauthorized = useRef(onUnauthorized);
  useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);
  const request = useMemo(
    () => ({ api, workspaceId, officeId, selfId, conversation, connected, attempt }),
    [api, workspaceId, officeId, selfId, conversation, connected, attempt],
  );

  useEffect(() => {
    const controller = new AbortController();
    void api
      .workspaceMembers(workspaceId, controller.signal)
      .then((members) => {
        if (controller.signal.aborted) return;
        setDirectoryError(false);
        setUsers(
          members.map((member, index) => ({
            userId: member.userId,
            name: member.displayName,
            color: COLORS[index % COLORS.length]!,
          })),
        );
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) unauthorized.current();
        setDirectoryError(true);
        setUsers([]);
      });
    return () => controller.abort();
  }, [api, workspaceId, connected, attempt]);

  useEffect(() => {
    const controller = new AbortController();
    void request.api
      .spaceMessages(request.workspaceId, request.officeId, request.conversation, controller.signal)
      .then(({ messages, nextCursor }) => {
        if (controller.signal.aborted) return;
        setLoaded({ ...EMPTY, request, messages, nextCursor, loading: false, available: true });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) unauthorized.current();
        setLoaded({
          ...EMPTY,
          request,
          loading: false,
          error: 'Could not load messages. Check your access and connection, then retry.',
        });
      });
    return () => {
      controller.abort();
      historyRequest.current?.abort();
      historyRequest.current = null;
    };
  }, [request]);

  const state = loaded.request === request ? loaded : EMPTY;
  const incoming = events[realtimeKey];
  const messages = useMemo<ChatMessage[]>(
    () =>
      state.available
        ? mergeSpaceMessages(
            state.messages,
            (incoming ?? []).filter((message) => messageBelongsTo(message, conversation, selfId)),
          ).map((message) => ({
            id: message.id,
            participantId: message.senderId,
            userId: message.senderId,
            name: message.senderName,
            text: message.text,
            createdAt: message.createdAt,
            channel: conversation.kind === 'channel' ? 'channel' : 'dm',
            channelId: conversation.kind === 'channel' ? conversation.id : undefined,
            dmKey: conversation.kind === 'dm' ? realtimeKey : undefined,
          }))
        : [],
    [state.available, state.messages, incoming, conversation, selfId, realtimeKey],
  );

  function updateAvailable(change: (previous: ChatState) => ChatState) {
    setLoaded((current) =>
      current.request === request && current.available ? change(current) : current,
    );
  }

  async function loadOlder() {
    if (!state.available || !state.nextCursor || historyRequest.current) return;
    const controller = new AbortController();
    historyRequest.current = controller;
    const update = (change: (previous: ChatState) => ChatState) => {
      if (!controller.signal.aborted) updateAvailable(change);
    };
    update((previous) => ({ ...previous, loadingOlder: true, historyError: '' }));
    try {
      const { messages, nextCursor } = await api.spaceMessages(
        workspaceId,
        officeId,
        conversation,
        controller.signal,
        state.nextCursor,
      );
      update((previous) => ({
        ...previous,
        loadingOlder: false,
        nextCursor,
        messages: mergeSpaceMessages(previous.messages, messages),
      }));
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) unauthorized.current();
      const denied =
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403 || error.status === 404);
      update((previous) => ({
        ...previous,
        loadingOlder: false,
        ...(denied
          ? {
              messages: [],
              nextCursor: undefined,
              available: false,
              error: 'This conversation is no longer available. Retry to check access.',
            }
          : { historyError: 'Could not load older messages. Try again.' }),
      }));
    } finally {
      if (historyRequest.current === controller) historyRequest.current = null;
    }
  }

  async function send(text: string) {
    if (sending.current.has(draftKey)) throw new Error('send_in_progress');
    sending.current.add(draftKey);
    const previous = pending.current.get(draftKey);
    const message = previous?.text === text ? previous : { text, id: crypto.randomUUID() };
    pending.current.set(draftKey, message);
    try {
      const sent = await api.sendSpaceMessage(workspaceId, officeId, conversation, {
        clientMessageId: message.id,
        text,
      });
      updateAvailable((current) => ({
        ...current,
        messages: mergeSpaceMessages(current.messages, [sent]),
        error: '',
      }));
      pending.current.delete(draftKey);
      setDrafts((current) =>
        current[draftKey]?.trim() === text ? { ...current, [draftKey]: '' } : current,
      );
    } catch (error) {
      const denied =
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403 || error.status === 404);
      if (error instanceof ApiError && error.status === 401) unauthorized.current();
      updateAvailable((current) => ({
        ...current,
        ...(denied ? { ...EMPTY, request, loading: false } : {}),
        error: denied
          ? 'This conversation is no longer available. Retry to check access.'
          : 'Your message could not be sent. Press Send to retry.',
      }));
      throw error;
    } finally {
      sending.current.delete(draftKey);
    }
  }
  return {
    conversation,
    directoryError,
    select: setConversation,
    users,
    messages,
    hasOlderMessages: state.available && Boolean(state.nextCursor),
    loadingOlder: state.loadingOlder,
    historyError: state.historyError,
    loadOlder,
    draft: drafts[draftKey] ?? '',
    setDraft: (text: string) => setDrafts((current) => ({ ...current, [draftKey]: text })),
    send,
    available: state.available,
    status: state.loading ? 'Loading recent messages…' : state.error,
    retry: () => setAttempt((value) => value + 1),
    key,
  };
}

export type SpaceChat = ReturnType<typeof useSpaceChat>;
