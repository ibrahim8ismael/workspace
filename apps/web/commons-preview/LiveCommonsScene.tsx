import { useEffect, useRef, useState, type ReactNode } from 'react';
import Phaser from 'phaser';
import type {
  ConversationAreas,
  MeetingZones,
  OfficeBootstrapResponse,
  OfficeDesk,
  RoomAccess,
  RoomEntryRequest,
  TemporaryRoomItems,
  WorldSnapshot,
} from '@gather/contracts';
import {
  createTileCollision,
  GATHER_RECEPTION,
  getWorkspaceLayoutProfile,
  usesSquareStudioOffices,
  pixelToTile,
  WORKSPACE_STUDIO_OPEN_AREA,
  WORKSPACE_REPO_CAMPUS_COURTYARD,
  WORKSPACE_REPO_CAMPUS_HALL_COURTYARD,
  getWorkspaceLayoutTemplate,
  WORKSPACE_STUDIO_LANDSCAPE,
} from '@gather/world';
import type { TilePoint } from '@gather/world';
import { adjacentSeat, workspaceRoute } from './workspace-navigation';
import { AvatarPositionPlayback, playbackFacing } from './avatar-position-playback';
import { workspaceRoomVisuals } from './workspace-room-visuals';
import type { WorkspaceRoomDoorVisual, WorkspaceRoomLight } from './workspace-room-visuals';
import { readPreview } from './data';
import {
  workspaceLayoutArt,
  workspaceArtFor,
  workspaceFurnitureFor,
  workspaceStudioCourtyard,
  campusCourtyard,
  campusOfficeNorth,
  campusAvatar,
  workspaceOrthogonalOpenArea,
  workspaceStudioAvatar,
  workspaceStudioLandscape,
} from './workspace-layout-art';
import { deskPlantUrl } from '../sprites/repoOfficeAssets';
import { deskDisplay } from '../src/features/office/desk-claims';
import { createCommonsSceneCleanup } from './scene-lifecycle';
import './preview.css';
import gatherAvatarUrl from '../../../gather map/gather-v1-originals/avatars/sdk-example.png?url';
import gatherAvatarFrames from '../../../gather map/gather-v1-originals/avatars/manifest.json';
import { gatherWorkspaceArt } from './gather-workspace-art';

type Assets = ReturnType<typeof readPreview>;
type Frame = Assets['avatarFrames'][number];
type ObjectFrame = Assets['objectFrames'][number];
type Direction = 'north' | 'east' | 'south' | 'west';
const avatarRows = { north: 0, east: 1, south: 2, west: 3 };
const avatarTexture = 'workspace-studio-avatar';
const temporaryItemTexture = 'temporary-room-plant';
const northOfficeTexture = 'workspace-art-private-office-north';
const speechBarHeights = [
  [6, 12, 8],
  [10, 6, 12],
  [12, 10, 6],
  [8, 12, 10],
] as const;
const landscapeTexture = 'workspace-studio-landscape';
const orthogonalOpenAreaTexture = 'workspace-orthogonal-open-area';
type NavigationTarget = { x: number; y: number; nonce: number; participantId: string };
type NavigationResult = 'moving' | 'nearby' | 'stopped' | 'unavailable';
type Movement = (dx: -1 | 0 | 1, dy: -1 | 0 | 1, waypoint?: TilePoint) => void;
type SceneActions = {
  onSit?: (id: string) => void;
  onStand?: () => void;
  onSelect?: (id: string, trigger?: HTMLElement) => void;
  onNavigationResult?: (id: string, result: NavigationResult) => void;
  onManualCamera?: () => void;
};
type Pose = 'standing' | 'sitting';
type AvatarView = {
  image: Phaser.GameObjects.Image;
  name: Phaser.GameObjects.Text;
  shadow?: Phaser.GameObjects.Ellipse;
  speech?: { badge: Phaser.GameObjects.Graphics; phase: number };
  playback?: AvatarPositionPlayback;
  motion: {
    facing: Direction;
    displayedFacing: Direction;
    seated: boolean;
    movedAt: number;
    walkDistance: number;
    walkingSince: number;
    frame: number;
  };
};
type MountedScene = {
  cleanup: () => void;
  setFollow: (follow: boolean) => void;
  zoomBy: (factor: number) => void;
  showOverview: () => void;
  navigate: (target: NavigationTarget | undefined) => void;
  updateSnapshot: (snapshot: WorldSnapshot) => void;
  updateSpeakers: (ids: readonly string[]) => void;
  updateAreas: (areas: ConversationAreas['areas']) => void;
  updateDesks: (desks: readonly OfficeDesk[]) => void;
  updateRoomAccess: (access: RoomAccess | null, entry?: RoomEntryRequest) => void;
  updateRoomItems: (rooms: TemporaryRoomItems | null) => void;
  updateMeetingZones: (zones: MeetingZones['zones']) => void;
  updateCurrentMeetingZone: (zone: MeetingZones['zones'][number] | null) => void;
};

function avatarFrame(
  assets: Assets,
  appearance: { bodyId: string; paletteId: string },
  pose: Pose,
  direction: Direction,
) {
  const selected = assets.avatarFrames.find(
    (frame) =>
      frame.frameId ===
      `${appearance.bodyId}-${pose === 'standing' ? 'stand' : 'sit'}-${direction}`,
  );
  return (
    selected ??
    assets.avatarFrames.find(
      (frame) =>
        frame.frameId ===
        `${assets.catalog.defaultAppearance.bodyId}-${pose === 'standing' ? 'stand' : 'sit'}-${direction}`,
    )!
  );
}

function mountScene(
  parent: HTMLElement,
  bootstrap: OfficeBootstrapResponse,
  initialSnapshot: WorldSnapshot,
  localParticipationId: string,
  ready: () => void,
  failed: () => void,
  onMovement: Movement,
  isInputPaused: () => boolean,
  initialAreas: ConversationAreas['areas'],
  initialMeetingZones: MeetingZones['zones'],
  initialCurrentMeetingZone: MeetingZones['zones'][number] | null,
  actions: SceneActions,
): MountedScene {
  const assets = readPreview();
  const generatedWorkspace = bootstrap.manifest.mapId === 'workspace';
  if (
    generatedWorkspace
      ? !bootstrap.geometry ||
        assets.manifest.assetManifestVersion !== bootstrap.manifest.assetManifestVersion
      : assets.manifest.mapVersion !== bootstrap.mapVersion
  ) {
    failed();
    return {
      cleanup: () => parent.remove(),
      setFollow: () => undefined,
      zoomBy: () => undefined,
      showOverview: () => undefined,
      navigate: () => undefined,
      updateSnapshot: () => undefined,
      updateSpeakers: () => undefined,
      updateAreas: () => undefined,
      updateDesks: () => undefined,
      updateMeetingZones: () => undefined,
      updateRoomAccess: () => undefined,
      updateRoomItems: () => undefined,
      updateCurrentMeetingZone: () => undefined,
    };
  }
  const geometry = bootstrap.geometry ?? assets.geometry;
  const gatherDeskCount =
    bootstrap.layoutPreset === 'gather-hello-world' ? bootstrap.layout?.[0]?.deskCount : undefined;
  const gatherArt =
    gatherDeskCount === undefined
      ? undefined
      : gatherWorkspaceArt(gatherDeskCount, {
          // Anchor existing versions to the server's reception tile.
          tx: GATHER_RECEPTION.tx - pixelToTile(geometry.spawn).tx,
          ty: GATHER_RECEPTION.ty - pixelToTile(geometry.spawn).ty,
          width: geometry.widthTiles,
          height: geometry.heightTiles,
        });
  const svgLayout = gatherArt ? [] : bootstrap.layout;
  const classicStudio = bootstrap.layoutPreset === 'studio';
  const compactHall = bootstrap.layoutPreset === 'repo-campus-hall';
  const worldBounds = bootstrap.manifest.bounds;
  const campus = compactHall || bootstrap.layoutPreset === 'repo-campus';
  const expandableStudio = bootstrap.layoutPreset === 'studio-expandable';
  const orthogonalStudio = usesSquareStudioOffices(bootstrap.layoutPreset);
  const furniture = new Map(
    (svgLayout ?? []).flatMap((placement) =>
      workspaceFurnitureFor(placement.templateId, bootstrap.layoutPreset).map(
        ({ key, url }) => [key, url] as const,
      ),
    ),
  );
  const studio = classicStudio || orthogonalStudio || Boolean(gatherArt);
  const { catalog } = assets;
  const frames: Array<Frame | ObjectFrame> = [...assets.avatarFrames, ...assets.objectFrames];
  let disposed = false;
  let applyNavigation: MountedScene['navigate'] = () => undefined;
  let applyFollow: (follow: boolean) => void = () => undefined;
  let applyZoom: MountedScene['zoomBy'] = () => undefined;
  let applyOverview: MountedScene['showOverview'] = () => undefined;
  let applySnapshot: (snapshot: WorldSnapshot) => void = () => undefined;
  let applySpeakers: MountedScene['updateSpeakers'] = () => undefined;
  let applyAreas: (areas: ConversationAreas['areas']) => void = () => undefined;
  let applyDesks: MountedScene['updateDesks'] = () => undefined;
  let applyRoomAccess: MountedScene['updateRoomAccess'] = () => undefined;
  let applyRoomItems: MountedScene['updateRoomItems'] = () => undefined;
  let applyMeetingZones: (zones: MeetingZones['zones']) => void = () => undefined;
  let applyCurrentMeetingZone: (zone: MeetingZones['zones'][number] | null) => void = () =>
    undefined;
  const game = new Phaser.Game({
    type: Phaser.CANVAS,
    parent,
    width: worldBounds.width,
    height: worldBounds.height,
    backgroundColor: '#d7e5dc',
    pixelArt: true,
    roundPixels: true,
    // The workspace camera paints its background when the scene redraws.
    clearBeforeRender: !svgLayout,
    audio: { noAudio: true },
    input: { keyboard: true, mouse: !!svgLayout, touch: !!svgLayout, gamepad: false },
    scale: svgLayout
      ? { mode: Phaser.Scale.RESIZE, resizeInterval: 100 }
      : { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    scene: {
      preload(this: Phaser.Scene) {
        if (svgLayout) this.load.image(temporaryItemTexture, deskPlantUrl);
        if (gatherArt)
          for (const [key, url] of new Map(gatherArt.map(({ key, url }) => [key, url])))
            this.load.image(key, url);
        for (const frame of frames) this.load.image(frame.key, frame.url);
        if (studio) {
          this.load.spritesheet(
            avatarTexture,
            gatherArt ? gatherAvatarUrl : campus ? campusAvatar : workspaceStudioAvatar,
            { frameWidth: gatherArt ? 32 : 48, frameHeight: gatherArt ? 64 : 48 },
          );
          if (classicStudio) this.load.image(landscapeTexture, workspaceStudioLandscape);
          if (orthogonalStudio) {
            this.load.image(
              orthogonalOpenAreaTexture,
              campus
                ? campusCourtyard
                : expandableStudio
                  ? workspaceStudioCourtyard
                  : workspaceOrthogonalOpenArea,
            );
            for (const [key, url] of furniture) this.load.image(key, url);
          }
        }
        if (svgLayout) {
          if (compactHall) this.load.image(northOfficeTexture, campusOfficeNorth);
          for (const type of Object.keys(
            workspaceLayoutArt,
          ) as (keyof typeof workspaceLayoutArt)[]) {
            this.load.image(`workspace-art-${type}`, workspaceArtFor(type, bootstrap.layoutPreset));
          }
        }
      },
      create(this: Phaser.Scene) {
        if (disposed) return;
        const missingLayoutArt =
          svgLayout &&
          Object.keys(workspaceLayoutArt).some(
            (type) => !this.textures.exists(`workspace-art-${type}`),
          );
        if (
          (studio && !this.textures.exists(avatarTexture)) ||
          (classicStudio && !this.textures.exists(landscapeTexture)) ||
          (orthogonalStudio &&
            (!this.textures.exists(orthogonalOpenAreaTexture) ||
              [...furniture.keys()].some((key) => !this.textures.exists(key)))) ||
          (gatherArt && gatherArt.some(({ key }) => !this.textures.exists(key))) ||
          missingLayoutArt ||
          (compactHall && !this.textures.exists(northOfficeTexture)) ||
          frames.some((frame) => !this.textures.exists(frame.key))
        ) {
          failed();
          return;
        }
        for (const frame of frames)
          this.textures.get(frame.key).setFilter(Phaser.Textures.FilterMode.NEAREST);

        if (studio) this.textures.get(avatarTexture).setFilter(Phaser.Textures.FilterMode.NEAREST);
        const tileSize = geometry.tileSize;
        const mapWidth = geometry.widthTiles * tileSize;
        const mapHeight = geometry.heightTiles * tileSize;
        let paintPending = true;
        let followUntil = 0;
        const invalidate = () => {
          paintPending = true;
        };
        let latest = initialSnapshot;
        if (svgLayout) {
          // Keep input/update at native cadence. Preserve the previous Canvas frame
          // between changes instead of redrawing an unchanged office.
          const render = this.sys.render.bind(this.sys);
          this.sys.render = (renderer) => {
            if (!paintPending && performance.now() >= followUntil) return;
            paintPending = false;
            render(renderer);
          };
        }
        const doors = this.add.graphics().setDepth(0);
        const lockLabels = this.add.group();
        const roomLocks = this.add.graphics().setDepth(10_000_001);
        const workspaceDoorGeometry = svgLayout
          ? workspaceRoomVisuals(svgLayout, bootstrap.layoutPreset, [], localParticipationId).doors
          : [];
        let lockedRoomIds = new Set<string>();
        let meetingZones = initialMeetingZones;
        let doorLabels: string[] = [];
        const updateMapLabel = () => {
          const locked = meetingZones.filter(({ meeting }) => meeting?.locked);
          this.game.canvas?.setAttribute('role', 'img');
          this.game.canvas?.setAttribute(
            'aria-label',
            [
              gatherArt
                ? '50 Hello World live office.'
                : svgLayout
                  ? 'Live workspace floor plan.'
                  : 'Live Commons office map.',
              ...doorLabels,
              ...locked.map(({ label }) => `${label} locked`),
              ...workspaceDoorGeometry
                .filter(({ roomId }) => lockedRoomIds.has(roomId))
                .map(({ label }) => `${label} locked`),
            ].join('. '),
          );
        };
        const drawRoomLocks = () => {
          roomLocks.clear();
          const fixedDoors = meetingZones.map(
            ({ zoneId: roomId, bounds, entrances, tileSize }) => ({
              roomId,
              bounds,
              entrances: entrances.map((entrance) => ({ ...entrance, span: 1 })),
              tileSize,
            }),
          );
          for (const { roomId, bounds, entrances, tileSize } of [
            ...workspaceDoorGeometry,
            ...fixedDoors,
          ]) {
            if (
              !lockedRoomIds.has(roomId) &&
              !meetingZones.some(({ zoneId, meeting }) => zoneId === roomId && meeting?.locked)
            )
              continue;
            for (const { side, at, span } of entrances) {
              const horizontal = side === 'north' || side === 'south';
              const x =
                (horizontal ? at + span / 2 : bounds.tx + (side === 'east' ? bounds.width : 0)) *
                tileSize;
              const y =
                (horizontal ? bounds.ty + (side === 'south' ? bounds.height : 0) : at + span / 2) *
                tileSize;
              roomLocks.fillStyle(0x6f2928, 1).fillRoundedRect(x - 13, y - 13, 26, 26, 6);
              roomLocks.lineStyle(2, 0xff8278, 1).strokeRoundedRect(x - 12, y - 12, 24, 24, 5);
              roomLocks.lineStyle(2, 0xffb6aa, 1).strokeRoundedRect(x - 4, y - 7, 8, 10, 4);
              roomLocks.fillStyle(0xff8278, 1).fillRoundedRect(x - 7, y - 2, 14, 9, 2);
              roomLocks.fillStyle(0x6f2928, 1).fillCircle(x, y + 2, 1.3);
            }
          }
          updateMapLabel();
          invalidate();
        };
        applyMeetingZones = (zones) => {
          meetingZones = zones;
          lockLabels.clear(true, true);
          for (const { bounds, tileSize, meeting } of zones) {
            if (!meeting?.locked) continue;
            lockLabels.add(
              this.add
                .text(
                  (bounds.tx + bounds.width / 2) * tileSize,
                  (bounds.ty + 0.5) * tileSize,
                  'Locked',
                  {
                    fontSize: '22px',
                    color: '#ffffff',
                    backgroundColor: '#492a37',
                    padding: { x: 8, y: 4 },
                  },
                )
                .setOrigin(0.5)
                .setDepth(3),
            );
          }
          if (!svgLayout || gatherArt) drawMeetingDoors(zones);
          drawRoomLocks();
        };
        const drawDoorStates = (
          states: readonly (
            | WorkspaceRoomDoorVisual
            | {
                label: string;
                bounds: { tx: number; ty: number; width: number; height: number };
                tileSize: number;
                entrances: Array<{
                  side: 'north' | 'south' | 'east' | 'west';
                  at: number;
                  span?: number;
                }>;
                closed: boolean;
              }
          )[],
        ) => {
          invalidate();
          doors.clear();
          const labels: string[] = [];
          for (const state of states) {
            labels.push(`${state.label} door ${state.closed ? 'closed' : 'open'}`);
            for (const entrance of state.entrances) {
              const tile = state.tileSize;
              const opening = tile * (entrance.span ?? 1);
              const { tx, ty, width, height } = state.bounds;
              const horizontal = entrance.side === 'north' || entrance.side === 'south';
              const x = horizontal
                ? entrance.at * tile
                : (entrance.side === 'west' ? tx : tx + width) * tile -
                  (entrance.side === 'east' ? 8 : 0);
              const y = horizontal
                ? (entrance.side === 'north' ? ty : ty + height) * tile -
                  (entrance.side === 'south' ? 8 : 0)
                : entrance.at * tile;
              doors.fillStyle(0x8e5a30, 1);
              if (state.closed) {
                doors.fillRect(x, y, horizontal ? opening : 8, horizontal ? 8 : opening);
                doors.fillStyle(0xe8a876, 1);
                doors.fillRect(
                  x + 2,
                  y + 2,
                  horizontal ? opening - 4 : 4,
                  horizontal ? 4 : opening - 4,
                );
                doors.fillStyle(0x8fa3b8, 1);
                doors.fillRect(
                  horizontal ? x + opening - 8 : x + 2,
                  horizontal ? y + 2 : y + opening / 2 - 2,
                  3,
                  4,
                );
              } else if (svgLayout) {
                continue;
              } else if (horizontal) {
                doors.fillRect(x, y, 7, 8);
                doors.fillRect(x + tile - 7, y, 7, 8);
              } else {
                doors.fillRect(x, y, 8, 7);
                doors.fillRect(x, y + tile - 7, 8, 7);
              }
            }
          }
          doorLabels = labels;
          updateMapLabel();
        };
        const drawMeetingDoors = (zones: MeetingZones['zones']) =>
          drawDoorStates(
            zones.map(({ label, bounds, tileSize, entrances, occupancy }) => ({
              label,
              bounds,
              tileSize,
              entrances,
              closed: occupancy.length > 0,
            })),
          );
        this.game.canvas?.setAttribute('data-map-version', bootstrap.mapVersion);
        if (gatherDeskCount !== undefined)
          this.game.canvas?.setAttribute('data-desk-count', String(gatherDeskCount));
        if (gatherArt) this.game.canvas?.setAttribute('data-avatar-style', 'gather-classic');
        if (svgLayout) {
          this.game.canvas?.setAttribute(
            'data-private-office-count',
            String(svgLayout.filter(({ templateId }) => templateId === 'private-office').length),
          );
        }
        const lighting = this.add.graphics().setDepth(gatherArt ? 0.5 : 10_000_000);
        let displayedRoomId: string | null | undefined;
        const drawLighting = (zone: WorkspaceRoomLight | null) => {
          const nextRoomId = zone?.roomId ?? null;
          if (displayedRoomId === nextRoomId) return;
          displayedRoomId = nextRoomId;
          invalidate();
          lighting.clear();
          if (!zone) {
            if (this.game.canvas) {
              delete this.game.canvas.dataset.roomLighting;
              delete this.game.canvas.dataset.activeRoomId;
              delete this.game.canvas.dataset.activeRoomLabel;
            }
            return;
          }
          if (this.game.canvas) {
            this.game.canvas.dataset.roomLighting = 'dimmed';
            this.game.canvas.dataset.activeRoomId = zone.roomId;
            this.game.canvas.dataset.activeRoomLabel = zone.label;
          }
          const { tx, ty, width, height } = zone.bounds;
          const x = Math.max(0, tx * zone.tileSize - 24);
          const y = Math.max(0, ty * zone.tileSize - 42);
          const right = Math.min(mapWidth, (tx + width) * zone.tileSize + 24);
          const bottom = Math.min(mapHeight, (ty + height) * zone.tileSize + 12);
          const roomHeight = bottom - y;
          const dim = (left: number, top: number, w: number, h: number) => {
            if (w > 0 && h > 0) lighting.fillStyle(0x101820, 0.28).fillRect(left, top, w, h);
          };
          dim(0, 0, mapWidth, y);
          dim(0, y, x, roomHeight);
          dim(right, y, mapWidth - right, roomHeight);
          dim(0, bottom, mapWidth, mapHeight - bottom);
        };
        let roomTilesByParticipant = new Map<string, number>();
        let displayedDoors: boolean[] = [];
        const drawWorkspaceRoomVisuals = (snapshot: WorldSnapshot) => {
          if (!svgLayout) return;
          let changed = roomTilesByParticipant.size !== snapshot.participants.length;
          const tiles = new Map<string, number>();
          for (const { participationId, position } of snapshot.participants) {
            const { tx, ty } = pixelToTile(position);
            const tile = ty * geometry.widthTiles + tx;
            tiles.set(participationId, tile);
            if (roomTilesByParticipant.get(participationId) !== tile) changed = true;
          }
          if (!changed && displayedDoors.length) return;
          roomTilesByParticipant = tiles;
          const state = workspaceRoomVisuals(
            svgLayout,
            bootstrap.layoutPreset,
            snapshot.participants,
            localParticipationId,
          );
          const closed = state.doors.map((door) => door.closed);
          if (
            closed.length !== displayedDoors.length ||
            closed.some((door, index) => door !== displayedDoors[index])
          ) {
            displayedDoors = closed;
            drawDoorStates(state.doors);
          }
          drawLighting(state.activeRoom);
        };
        const meetingRoomLight = (zone: MeetingZones['zones'][number] | null) =>
          zone
            ? {
                roomId: zone.zoneId,
                label: zone.label,
                bounds: zone.bounds,
                tileSize: zone.tileSize,
              }
            : null;
        let currentMeetingZone = initialCurrentMeetingZone;
        let gatherDesks: readonly OfficeDesk[] = [];
        const drawGatherLighting = () => {
          const local = latest.participants.find(
            ({ participationId }) => participationId === localParticipationId,
          );
          const point = local && pixelToTile(local.position);
          const desk =
            point &&
            gatherDesks.find(
              ({ seatId, claimArea: area, status }) =>
                (status === 'yours' || local?.seatId === seatId) &&
                point.tx >= area.tx &&
                point.tx < area.tx + area.width &&
                point.ty >= area.ty &&
                point.ty < area.ty + area.height,
            );
          drawLighting(
            desk
              ? { roomId: desk.seatId, label: desk.label, bounds: desk.claimArea, tileSize }
              : meetingRoomLight(currentMeetingZone),
          );
        };
        applyMeetingZones(initialMeetingZones);
        if (!svgLayout || gatherArt) {
          drawLighting(meetingRoomLight(currentMeetingZone));
          applyCurrentMeetingZone = (zone) => {
            currentMeetingZone = zone;
            if (gatherArt) drawGatherLighting();
            else drawLighting(meetingRoomLight(zone));
          };
        }

        if (gatherArt) {
          const floor = this.textures.createCanvas('gather-floor', mapWidth, mapHeight);
          if (!floor) {
            failed();
            return;
          }
          const context = floor.getContext();
          context.imageSmoothingEnabled = false;
          for (const { key, x, y, width, height } of gatherArt) {
            const sprite = this.textures.get(key).getSourceImage() as HTMLImageElement;
            context.drawImage(
              sprite,
              x,
              y,
              width ?? sprite.naturalWidth,
              height ?? sprite.naturalHeight,
            );
          }
          floor.refresh();
          this.add.image(0, 0, 'gather-floor').setOrigin(0).setDepth(-100);
        } else if (svgLayout) {
          // Corridor patterns and room art are immutable after bootstrap. Rasterize them once.
          const floor = this.textures.createCanvas('workspace-floor', mapWidth, mapHeight);
          if (!floor) {
            failed();
            return;
          }
          const context = floor.getContext();
          context.imageSmoothingEnabled = false;
          context.fillStyle = campus ? '#343f4c' : '#e4eae1';
          context.fillRect(0, 0, mapWidth, mapHeight);
          // All floor sources come from Phaser's image loader.
          const texture = (key: string) =>
            this.textures.get(key).getSourceImage() as HTMLImageElement;
          const corridor = context.createPattern(texture('workspace-art-corridor'), 'repeat');
          if (corridor) {
            context.fillStyle = corridor;
            for (const segment of getWorkspaceLayoutProfile(bootstrap.layoutPreset, svgLayout)
              .corridors) {
              context.save();
              context.translate(segment.tx * tileSize, segment.ty * tileSize);
              context.fillRect(0, 0, segment.width * tileSize, segment.height * tileSize);
              context.restore();
            }
          }
          if (classicStudio) {
            context.drawImage(
              texture(landscapeTexture),
              WORKSPACE_STUDIO_LANDSCAPE.tx * tileSize,
              WORKSPACE_STUDIO_LANDSCAPE.ty * tileSize,
            );
          }
          if (studio)
            this.game.canvas?.setAttribute('data-avatar-style', campus ? 'campus-robot' : 'studio');
          if (campus) {
            const { tx, ty } = compactHall
              ? WORKSPACE_REPO_CAMPUS_HALL_COURTYARD
              : WORKSPACE_REPO_CAMPUS_COURTYARD;
            context.drawImage(texture(orthogonalOpenAreaTexture), tx * tileSize, ty * tileSize);
          } else if (orthogonalStudio) {
            const { tx, ty, width, height } = WORKSPACE_STUDIO_OPEN_AREA;
            const areaTexture = texture(orthogonalOpenAreaTexture);
            if (expandableStudio) {
              const pattern = context.createPattern(areaTexture, 'repeat');
              if (pattern) {
                context.fillStyle = pattern;
                context.fillRect(tx * tileSize, ty * tileSize, width * tileSize, height * tileSize);
              }
              context.strokeStyle = '#668572';
              context.lineWidth = 6;
              context.strokeRect(tx * tileSize, ty * tileSize, width * tileSize, height * tileSize);
            } else {
              context.drawImage(areaTexture, tx * tileSize, (ty - 1) * tileSize);
            }
            context.fillStyle = '#344a41';
            context.font = '20px Arial, sans-serif';
            context.textAlign = 'center';
            context.fillText(
              expandableStudio ? 'Courtyard' : 'Open area',
              (tx + width / 2) * tileSize,
              (ty + 1.875) * tileSize,
            );
          }
          for (const placement of svgLayout) {
            const template = getWorkspaceLayoutTemplate(
              placement.templateId,
              bootstrap.layoutPreset,
              placement.origin,
            );
            const x = placement.origin.tx * tileSize;
            const y = placement.origin.ty * tileSize;
            context.drawImage(
              texture(
                compactHall &&
                  placement.templateId === 'private-office' &&
                  template.door.side === 'north'
                  ? northOfficeTexture
                  : `workspace-art-${placement.templateId}`,
              ),
              x,
              y,
              template.width * tileSize,
              template.height * tileSize,
            );
            for (const sprite of workspaceFurnitureFor(
              placement.templateId,
              bootstrap.layoutPreset,
            )) {
              context.drawImage(
                texture(sprite.key),
                x + sprite.x,
                y + sprite.y,
                sprite.width,
                sprite.height,
              );
            }
            if (placement.templateId !== 'reception') continue;
            this.add
              .text(
                x + (template.width * tileSize) / 2,
                orthogonalStudio && placement.id === 'reception'
                  ? y + (template.height - 1.4) * tileSize
                  : template.door.side === 'north'
                    ? y + template.height * tileSize + 8
                    : y - (bootstrap.layoutPreset ? 25 : 20),
                'Reception',
                {
                  fontFamily: 'Arial, sans-serif',
                  fontSize: bootstrap.layoutPreset ? '20px' : '14px',
                  color: '#344a41',
                },
              )
              .setOrigin(0.5, 0)
              .setDepth(-80);
          }
          floor.refresh();
          floor.setFilter(Phaser.Textures.FilterMode.NEAREST);
          this.add.image(0, 0, 'workspace-floor').setOrigin(0).setDepth(-100);
        } else {
          const ground = this.add.graphics().setDepth(-100);
          ground.fillStyle(0xe5e7d8).fillRect(0, 0, mapWidth, mapHeight);
          ground.lineStyle(1, 0xd5d8cb, 0.55);
          for (let tx = 0; tx <= geometry.widthTiles; tx += 1)
            ground.lineBetween(tx * tileSize, 0, tx * tileSize, mapHeight);
          for (let ty = 0; ty <= geometry.heightTiles; ty += 1)
            ground.lineBetween(0, ty * tileSize, mapWidth, ty * tileSize);

          for (const zone of geometry.zones) {
            const { tx, ty, width, height } = zone.bounds;
            const area = this.add.graphics().setDepth(-90);
            area.fillStyle(zone.kind === 'meeting' ? 0xe9d7ad : 0xc9dfd0, 0.72);
            area.fillRect(tx * tileSize, ty * tileSize, width * tileSize, height * tileSize);
            area.lineStyle(2, zone.kind === 'meeting' ? 0xb69a62 : 0x83a894, 0.8);
            area.strokeRect(tx * tileSize, ty * tileSize, width * tileSize, height * tileSize);
            this.add
              .text((tx + width / 2) * tileSize, ty * tileSize + 5, zone.label, {
                fontFamily: 'Arial, sans-serif',
                fontSize: '11px',
                color: '#53665a',
                align: 'center',
              })
              .setOrigin(0.5, 0)
              .setDepth(-80);
          }
        }

        const proximityAreas = this.add.graphics().setDepth(-85);
        const drawAreas = (areas: ConversationAreas['areas']) => {
          invalidate();
          proximityAreas.clear();
          const colors = [0x52d5b7, 0xa68aff, 0xffbd66, 0x69b9ff, 0xff83a4];
          for (const area of areas) {
            const color =
              colors[
                [...area.areaId].reduce((hash, char) => hash + char.charCodeAt(0), 0) %
                  colors.length
              ]!;
            proximityAreas
              .fillStyle(color, 0.035)
              .fillCircle(area.center.x, area.center.y, area.radius);
            proximityAreas.fillStyle(color, 0.95);
            const dotCount = Math.min(
              128,
              Math.max(36, Math.ceil((2 * Math.PI * area.radius) / 12)),
            );
            for (let index = 0; index < dotCount; index += 1) {
              const angle = (index / dotCount) * 2 * Math.PI;
              proximityAreas.fillCircle(
                area.center.x + Math.cos(angle) * area.radius,
                area.center.y + Math.sin(angle) * area.radius,
                1.5,
              );
            }
          }
        };
        drawAreas(initialAreas);
        applyAreas = drawAreas;

        if (!svgLayout) {
          const walls = this.add.graphics().setDepth(-20);
          walls.lineStyle(4, 0x36584b, 1);
          for (const [from, to] of geometry.blockedEdges) {
            if (from.tx === to.tx) {
              const left = from.tx * tileSize;
              const top = Math.max(from.ty, to.ty) * tileSize;
              walls.lineBetween(left, top, left + tileSize, top);
            } else {
              const left = Math.max(from.tx, to.tx) * tileSize;
              const top = from.ty * tileSize;
              walls.lineBetween(left, top, left, top + tileSize);
            }
          }

          const table = assets.objectFrames.find(
            (frame) => frame.spriteId === catalog.bindings.tableSpriteId,
          )!;
          const chair = assets.objectFrames.find(
            (frame) => frame.spriteId === catalog.bindings.chairBackrestSpriteId,
          )!;
          for (const object of geometry.objects) {
            if (!catalog.bindings.tableObjectIds.includes(object.objectId)) continue;
            const minX = Math.min(...object.blockedTiles.map((tile) => tile.tx)) * tileSize;
            const minY = Math.min(...object.blockedTiles.map((tile) => tile.ty)) * tileSize;
            this.add
              .image(minX + table.footOrigin.x, minY + table.footOrigin.y, table.key)
              .setOrigin(table.footOrigin.x / table.width, table.footOrigin.y / table.height)
              .setDepth(catalog.drawOrder.indexOf(table.role) * 100_000 + minY);
            for (const seat of object.seats) {
              const x = (seat.tile.tx + 0.5) * tileSize;
              const y = (seat.tile.ty + 0.5) * tileSize;
              this.add
                .image(x, y, chair.key)
                .setOrigin(chair.footOrigin.x / chair.width, chair.footOrigin.y / chair.height)
                .setDepth(catalog.drawOrder.indexOf(chair.role) * 100_000 + y);
            }
          }
        }

        const avatars = new Map<string, AvatarView>();
        let followedAvatar: Phaser.GameObjects.Image | null = null;
        const seatDefinitions = geometry.objects.flatMap(({ seats }) => seats);
        // Opposite desk rows share a table. Its edge is the blocked side of the chair.
        const deskFacing = new Map<string, Direction>();
        if (gatherArt) {
          for (const { seatId, tile, exits } of seatDefinitions) {
            const up = exits.some((exit) => exit.ty < tile.ty);
            const down = exits.some((exit) => exit.ty > tile.ty);
            if (up !== down) deskFacing.set(seatId, up ? 'south' : 'north');
          }
        }
        const navigationBounds = { width: mapWidth, height: mapHeight };
        const navigationCollision = createTileCollision({
          blockedEdges: geometry.blockedEdges,
          blockedTiles: [
            ...('blockedTiles' in geometry ? (geometry.blockedTiles ?? []) : []),
            ...geometry.objects.flatMap(({ blockedTiles }) => blockedTiles),
          ],
        });
        if (svgLayout) {
          const temporaryItems = this.add.group();
          applyRoomItems = (snapshot) => {
            temporaryItems.clear(true, true);
            for (const room of snapshot?.rooms ?? []) {
              for (const { x, y } of room.items) {
                temporaryItems.add(
                  this.add.image(x, y, temporaryItemTexture).setDisplaySize(22, 22).setDepth(2),
                );
              }
            }
            this.game.canvas.dataset.temporaryItemCount = String(temporaryItems.getLength());
            invalidate();
          };
        }
        const hover = gatherArt ? this.add.graphics().setDepth(2) : undefined;
        const deskHint = gatherArt
          ? this.add
              .text(0, 0, '', {
                fontFamily: 'Arial, sans-serif',
                fontSize: '12px',
                color: '#ffffff',
                padding: { x: 6, y: 4 },
                resolution: 2,
              })
              .setOrigin(0.5, 1)
              .setDepth(10_000_002)
              .setVisible(false)
          : undefined;
        let hoveredSeat: string | undefined;
        const showSeat = (desk?: OfficeDesk) => {
          if (!hover || hoveredSeat === desk?.seatId) return;
          hoveredSeat = desk?.seatId;
          hover.clear();
          deskHint?.setVisible(Boolean(desk));
          if (desk) {
            const { text, color } = deskDisplay[desk.status];
            deskHint
              ?.setText(desk.label + ' · ' + text)
              .setBackgroundColor(color)
              .setPosition((desk.tile.tx + 0.5) * tileSize, desk.tile.ty * tileSize - 5);
            const { tx, ty, width, height } = desk.claimArea;
            hover
              .fillStyle(0xffffff, 0.13)
              .fillRect(tx * tileSize, ty * tileSize, width * tileSize, height * tileSize);
            hover
              .lineStyle(2, 0xffffff, 0.95)
              .strokeRoundedRect(
                desk.tile.tx * tileSize + 1,
                desk.tile.ty * tileSize + 1,
                tileSize - 2,
                tileSize - 2,
                5,
              );
            this.game.canvas.dataset.hoveredSeat = desk.seatId;
          } else delete this.game.canvas.dataset.hoveredSeat;
          invalidate();
        };
        const deskMarkers = this.add.group();
        applyDesks = (desks) => {
          if (gatherArt) {
            showSeat();
            gatherDesks = desks;
            drawGatherLighting();
          }
          deskMarkers.clear(true, true);
          for (const { tile, status } of desks) {
            if (gatherArt) {
              // Leave the chair visible. Full status is available on hover.
              if (status !== 'available')
                deskMarkers.add(
                  this.add
                    .circle(
                      (tile.tx + 0.86) * tileSize,
                      (tile.ty + 0.2) * tileSize,
                      4,
                      status === 'yours' ? 0x225ce0 : 0x475569,
                    )
                    .setStrokeStyle(1.5, 0xffffff)
                    .setDepth(3),
                );
              continue;
            }
            const { text, color } = deskDisplay[status];
            deskMarkers.add(
              this.add
                .text((tile.tx + 0.5) * tileSize, tile.ty * tileSize, text, {
                  color: '#ffffff',
                  backgroundColor: color,
                  fontSize: '13px',
                  padding: { x: 4, y: 2 },
                })
                .setOrigin(0.5)
                .setDepth(3),
            );
          }
          invalidate();
        };
        const keyFor = ({ tx, ty }: TilePoint) => `${tx},${ty}`;
        const currentSelf = () =>
          latest.participants.find(
            ({ participationId }) => participationId === localParticipationId,
          );
        type Route = {
          tiles: TilePoint[];
          memberId?: string;
          seatId?: string;
          lastProgressAt: number;
          lastPosition: { x: number; y: number };
          goalKey: string;
          goalStableSince: number;
          sentWaypoint?: TilePoint;
          sentAt: number;
        };
        let route: Route | null = null;
        const stopRoute = (result: NavigationResult) => {
          if (route?.sentWaypoint) onMovement(0, 0);
          if (route?.memberId) actions.onNavigationResult?.(route.memberId, result);
          route = null;
        };
        let lastEntryId: string | undefined;
        applyRoomAccess = (access, entry) => {
          const locked = new Set(
            access?.rooms.filter((room) => room.locked).map((room) => room.roomId),
          );
          if (
            locked.size !== lockedRoomIds.size ||
            [...locked].some((id) => !lockedRoomIds.has(id))
          ) {
            lockedRoomIds = locked;
            drawRoomLocks();
          }
          if (entry?.status === 'pending' && entry.requestId !== lastEntryId && route) {
            stopRoute('stopped');
          }
          lastEntryId = entry?.requestId;
        };
        const startRoute = (target: TilePoint, memberId?: string, seatId?: string) => {
          if (isInputPaused()) return;
          const self = currentSelf();
          if (!self || self.seatId || self.availability === 'away') return;
          const occupied = new Set(
            latest.seats
              .filter(
                ({ occupantParticipationId }) =>
                  occupantParticipationId && occupantParticipationId !== localParticipationId,
              )
              .flatMap(({ seatId }) => {
                const seat = seatDefinitions.find((entry) => entry.seatId === seatId);
                return seat ? [keyFor(seat.tile)] : [];
              }),
          );
          const from = pixelToTile(self.position);
          const lockedBoundaries = [
            ...workspaceDoorGeometry,
            ...meetingZones.map(({ zoneId: roomId, bounds }) => ({ roomId, bounds })),
          ];
          for (const {
            roomId,
            bounds: { tx, ty, width, height },
          } of lockedBoundaries) {
            if (!lockedRoomIds.has(roomId)) continue;
            const inside = (point: TilePoint) =>
              point.tx >= tx && point.tx < tx + width && point.ty >= ty && point.ty < ty + height;
            if (inside(from) || inside(target)) continue;
            for (let y = ty; y < ty + height; y++) {
              for (let x = tx; x < tx + width; x++) occupied.add(keyFor({ tx: x, ty: y }));
            }
          }
          if (memberId) occupied.add(keyFor(target));
          const tiles = workspaceRoute(
            pixelToTile(self.position),
            target,
            navigationBounds,
            navigationCollision,
            { occupied, adjacent: !!memberId },
          );
          if (!tiles) {
            if (route?.sentWaypoint) onMovement(0, 0);
            route = null;
            if (memberId) actions.onNavigationResult?.(memberId, 'unavailable');
            return;
          }
          if (route?.sentWaypoint) onMovement(0, 0);
          route = {
            tiles: tiles.length || memberId ? tiles : [target],
            memberId,
            seatId,
            lastProgressAt: this.time.now,
            lastPosition: self.position,
            goalKey: keyFor(target),
            goalStableSince: this.time.now,
            sentAt: Number.NEGATIVE_INFINITY,
          };
          if (memberId) actions.onNavigationResult?.(memberId, 'moving');
        };
        let follow = Boolean(gatherArt) || !svgLayout;
        const camera = this.cameras.main;
        const canvas = this.game.canvas;
        let viewportWidth = canvas.width;
        let viewportHeight = canvas.height;
        // Keep the front row and its tooltip clear of the floating toolbar.
        // Padding belongs to the camera, never to the walkable office.
        const edgePadding = () =>
          gatherArt && geometry.heightTiles <= 25 ? Math.min(52, viewportHeight * 0.1) : 0;
        const fitScale = () =>
          Math.min(viewportWidth / mapWidth, (viewportHeight - edgePadding() * 2) / mapHeight);
        const openingZoom = () =>
          Math.max(gatherArt ? 1.5 : 0.75, viewportWidth / mapWidth, viewportHeight / mapHeight) /
          fitScale();
        let useOpeningView = compactHall || Boolean(gatherArt);
        let zoomLevel = 1;
        const cameraCenter = () => ({
          x: camera.scrollX + viewportWidth / 2,
          y: camera.scrollY + viewportHeight / 2,
        });
        const setCameraZoom = (zoom: number) => {
          zoomLevel = zoom;
          camera.setZoom(zoom * fitScale());
          const boundsWidth = Math.max(mapWidth, viewportWidth / camera.zoom);
          const boundsHeight = Math.max(
            mapHeight + (2 * edgePadding()) / camera.zoom,
            viewportHeight / camera.zoom,
          );
          camera.setBounds(
            (mapWidth - boundsWidth) / 2,
            (mapHeight - boundsHeight) / 2,
            boundsWidth,
            boundsHeight,
          );
        };
        canvas.dataset.worldWidth = String(mapWidth);
        canvas.dataset.worldHeight = String(mapHeight);
        const cameraChanged = () => {
          showSeat();
          invalidate();
          const { x, y } = cameraCenter();
          canvas.dataset.cameraZoom = zoomLevel.toFixed(2);
          canvas.dataset.renderScale = String(fitScale());
          canvas.dataset.cameraScale = String(camera.zoom);
          canvas.dataset.cameraPan = `${x - mapWidth / 2},${y - mapHeight / 2}`;
        };
        if (svgLayout) {
          camera.setBackgroundColor('#25313c');
          const resizeCamera = () => {
            if (!canvas.width || !canvas.height) return;
            const position = useOpeningView ? currentSelf()?.position : undefined;
            const center = position ?? cameraCenter();
            viewportWidth = canvas.width;
            viewportHeight = canvas.height;
            camera.setSize(viewportWidth, viewportHeight);
            setCameraZoom(useOpeningView ? openingZoom() : zoomLevel);
            camera.centerOn(center.x, center.y);
            cameraChanged();
          };
          const spawn = useOpeningView ? currentSelf()?.position : undefined;
          setCameraZoom(useOpeningView ? openingZoom() : 1);
          camera.centerOn(spawn?.x ?? mapWidth / 2, spawn?.y ?? mapHeight / 2);
          cameraChanged();
          this.scale.on(Phaser.Scale.Events.RESIZE, resizeCamera);
          this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
            this.scale.off(Phaser.Scale.Events.RESIZE, resizeCamera);
          });
        }
        const updateCamera = () => {
          const image = avatars.get(localParticipationId)?.image;
          if (follow && image) {
            if (image !== followedAvatar) {
              camera.startFollow(image, false, 0.12, 0.12);
              followedAvatar = image;
            }
          } else if (followedAvatar) {
            camera.stopFollow();
            followedAvatar = null;
          }
        };
        applyFollow = (next) => {
          useOpeningView = false;
          invalidate();
          followUntil = next ? performance.now() + 800 : 0;
          follow = next;
          setCameraZoom(next ? (gatherArt ? openingZoom() : 1.85) : 1);
          updateCamera();
          if (!next) camera.centerOn(mapWidth / 2, mapHeight / 2);
          cameraChanged();
        };
        applyNavigation = (target) => {
          if (!target) {
            if (route?.memberId) stopRoute('stopped');
            return;
          }
          parent.parentElement?.focus({ preventScroll: true });
          startRoute(pixelToTile(target), target.participantId);
        };
        let dragStart: { x: number; y: number } | undefined;
        if (svgLayout) {
          const pointerOnCanvas = (pointer: Phaser.Input.Pointer) => {
            const event = pointer.event;
            const native = event && 'changedTouches' in event ? event.changedTouches[0] : event;
            const canvas = this.game.canvas;
            const rect = canvas.getBoundingClientRect();
            if (native && 'clientX' in native && rect.width > 0 && rect.height > 0) {
              return {
                x: ((native.clientX - rect.left) * canvas.width) / rect.width,
                y: ((native.clientY - rect.top) * canvas.height) / rect.height,
              };
            }
            return { x: pointer.x, y: pointer.y };
          };
          const worldPoint = (point: { x: number; y: number }) => ({
            x: camera.scrollX + viewportWidth / 2 + (point.x - viewportWidth / 2) / camera.zoom,
            y: camera.scrollY + viewportHeight / 2 + (point.y - viewportHeight / 2) / camera.zoom,
          });
          let dragged = false;
          let firstTap: { x: number; y: number; at: number } | undefined;
          const stopFollowing = () => {
            if (!follow) return;
            follow = false;
            followUntil = 0;
            updateCamera();
            actions.onManualCamera?.();
          };
          const pan = (dx: number, dy: number) => {
            useOpeningView = false;
            const center = cameraCenter();
            camera.centerOn(center.x + dx, center.y + dy);
            cameraChanged();
          };
          const zoomAt = (factor: number, point: { x: number; y: number }) => {
            useOpeningView = false;
            stopFollowing();
            const center = cameraCenter();
            const oldScale = camera.zoom;
            setCameraZoom(
              Phaser.Math.Clamp(
                zoomLevel * factor,
                1,
                Math.max(gatherArt ? 3 / fitScale() : 5, zoomLevel),
              ),
            );
            const offsetScale = 1 / oldScale - 1 / camera.zoom;
            camera.centerOn(
              center.x + (point.x - viewportWidth / 2) * offsetScale,
              center.y + (point.y - viewportHeight / 2) * offsetScale,
            );
            cameraChanged();
          };
          const wheel = (event: WheelEvent) => {
            firstTap = undefined;
            const rect = canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            event.preventDefault();
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
            const dx = event.deltaX * unit;
            const dy = event.deltaY * unit;
            if (event.shiftKey || (Math.abs(dx) > Math.abs(dy) && !event.ctrlKey)) {
              stopFollowing();
              pan(((dx || dy) * viewportWidth) / rect.width / camera.zoom, 0);
              return;
            }
            zoomAt(Math.exp(Phaser.Math.Clamp(-dy / 280, -1, 1)), {
              x: ((event.clientX - rect.left) * viewportWidth) / rect.width,
              y: ((event.clientY - rect.top) * viewportHeight) / rect.height,
            });
          };
          canvas.addEventListener('wheel', wheel, { passive: false });
          this.events.once(Phaser.Scenes.Events.SHUTDOWN, () =>
            canvas.removeEventListener('wheel', wheel),
          );
          applyZoom = (factor) => zoomAt(factor, { x: viewportWidth / 2, y: viewportHeight / 2 });
          applyOverview = () => {
            useOpeningView = false;
            stopFollowing();
            setCameraZoom(1);
            camera.centerOn(mapWidth / 2, mapHeight / 2);
            cameraChanged();
          };
          if (hover) this.input.on('gameout', () => showSeat());
          this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
            showSeat();
            if (isInputPaused()) return;
            dragStart = pointerOnCanvas(pointer);
            dragged = false;
          });
          this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
            if (hover && !pointer.isDown && !isInputPaused() && !currentSelf()?.seatId) {
              const tile = pixelToTile(worldPoint(pointerOnCanvas(pointer)));
              showSeat(
                gatherDesks.find((desk) => desk.tile.tx === tile.tx && desk.tile.ty === tile.ty),
              );
            }
            if (isInputPaused() || !dragStart || !pointer.isDown || zoomLevel <= 1) return;
            const point = pointerOnCanvas(pointer);
            const dx = dragStart.x - point.x;
            const dy = dragStart.y - point.y;
            if (!dragged && Math.hypot(dx, dy) < 5) return;
            firstTap = undefined;
            dragged = true;
            stopFollowing();
            pan(dx / camera.zoom, dy / camera.zoom);
            dragStart = point;
          });
          this.input.on('pointerupoutside', () => {
            firstTap = undefined;
            dragStart = undefined;
          });
          this.input.on('pointerup', (pointer: Phaser.Input.Pointer) => {
            const previousTap = firstTap;
            firstTap = undefined;
            const startedInside = Boolean(dragStart);
            dragStart = undefined;
            if (isInputPaused() || !startedInside || dragged || pointer.button !== 0) return;
            parent.parentElement?.focus({ preventScroll: true });
            const point = pointerOnCanvas(pointer);
            if (point.x < 0 || point.y < 0 || point.x >= viewportWidth || point.y >= viewportHeight)
              return;
            // Camera matrices commit on the next Phaser frame. Use the current
            // axis-aligned camera for clicks immediately after Fit or wheel zoom.
            const target = worldPoint(point);
            for (const [id, view] of avatars) {
              if (
                id !== localParticipationId &&
                // The top 24 pixels of the Classic strip are transparent.
                (!gatherArt || target.y >= view.image.y - 34) &&
                view.image.getBounds().contains(target.x, target.y)
              ) {
                actions.onSelect?.(id, parent.parentElement ?? undefined);
                return;
              }
            }
            const self = currentSelf();
            if (self?.seatId) return;
            if (gatherArt) {
              // Recognize both double clicks and touch double taps. Member selection stays single-click.
              const at = performance.now();
              if (
                !previousTap ||
                at - previousTap.at > 420 ||
                Math.hypot(previousTap.x - point.x, previousTap.y - point.y) > 10
              ) {
                firstTap = { ...point, at };
                return;
              }
            }
            const tile = pixelToTile(target);
            this.game.canvas.dataset.lastClickedTile = keyFor(tile);
            const seat = seatDefinitions.find((entry) => keyFor(entry.tile) === keyFor(tile));
            startRoute(tile, undefined, seat?.seatId);
          });
          this.input.keyboard?.on('keydown-E', () => {
            if (isInputPaused() || !parent.parentElement?.contains(document.activeElement)) return;
            const self = currentSelf();
            if (!self) return;
            if (self.seatId) {
              actions.onStand?.();
              return;
            }
            const here = pixelToTile(self.position);
            const seat = seatDefinitions.find(
              (entry) =>
                adjacentSeat(here, entry.tile, navigationBounds, navigationCollision) &&
                latest.seats.some(
                  ({ seatId, occupantParticipationId }) =>
                    seatId === entry.seatId && !occupantParticipationId,
                ),
            );
            if (seat) startRoute(here, undefined, seat.seatId);
          });
        }
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
        const avatarDepth = catalog.drawOrder.indexOf('avatar') * 100_000;
        let speakerIds = new Set<string>();
        const placeSpeechBadge = (view: AvatarView) => {
          const { image, speech } = view;
          speech?.badge
            .setPosition(
              image.x + (gatherArt ? 20 : studio ? 21 : 16),
              image.y - (studio ? 35 : 25),
            )
            .setDepth(image.depth + 2);
        };
        const drawSpeakers = (time: number) => {
          const phase = reduceMotion.matches ? -1 : Math.floor(time / 110) % 4;
          for (const id of speakerIds) {
            const view = avatars.get(id);
            if (!view) continue;
            if (!view.speech) {
              view.speech = { badge: this.add.graphics(), phase: Number.NaN };
              placeSpeechBadge(view);
            }
            const { badge } = view.speech;
            if (view.speech.phase === phase) continue;
            view.speech.phase = phase;
            const heights = phase === -1 ? [6, 12, 8] : speechBarHeights[phase]!;
            badge.clear();
            badge.fillStyle(0xffffff).fillRoundedRect(-12, -10, 24, 20, 4);
            badge.fillStyle(0x145f45).fillRoundedRect(-10, -8, 20, 16, 3);
            badge.fillStyle(0xe1ffe2);
            heights.forEach((height, index) => {
              badge.fillRect(-7 + 5 * index, -height / 2, 4, height);
            });
            invalidate();
          }
          if (gatherArt) {
            const visible = [...speakerIds].filter((id) => avatars.get(id)?.speech);
            this.game.canvas.dataset.selfSpeaking = String(visible.includes(localParticipationId));
            this.game.canvas.dataset.remoteSpeakers = String(
              visible.filter((id) => id !== localParticipationId).length,
            );
          }
        };
        applySpeakers = (ids) => {
          const nextIds = new Set(ids);
          for (const id of speakerIds) {
            if (nextIds.has(id)) continue;
            const view = avatars.get(id);
            if (!view?.speech) continue;
            view.speech.badge.destroy();
            delete view.speech;
            invalidate();
          }
          speakerIds = nextIds;
          drawSpeakers(this.time.now);
        };
        const displayPosition = (id: string, view: AvatarView, x: number, y: number) => {
          const distance = Math.hypot(view.image.x - x, view.image.y - y);
          if (!distance) return;
          const motion = view.motion;
          const now = this.time.now;
          if (!motion.seated && !reduceMotion.matches) {
            if (now - motion.movedAt >= 240) {
              motion.walkDistance = 0;
              motion.walkingSince = now;
            }
            motion.walkDistance += distance;
            motion.movedAt = now;
          }
          view.shadow?.setPosition(x, y);
          view.image.setPosition(x, y).setDepth(avatarDepth + y);
          view.name.setPosition(x, y - (studio ? 47 : 35)).setDepth(avatarDepth + y + 1);
          placeSpeechBadge(view);
          invalidate();
          if (follow && id === localParticipationId) {
            showSeat();
            followUntil = performance.now() + 800;
          }
        };
        let displayedSnapshot: WorldSnapshot | undefined;
        const drawSnapshot = (snapshot: WorldSnapshot) => {
          if (snapshot === displayedSnapshot) return;
          displayedSnapshot = snapshot;
          const receivedAt = performance.now();
          latest = snapshot;
          if (route?.memberId) {
            const memberId = route.memberId;
            const target = snapshot.participants.find(
              ({ participationId }) => participationId === memberId,
            );
            if (!target || target.availability === 'away') stopRoute('unavailable');
            else {
              const tile = pixelToTile(target.position);
              if (keyFor(tile) !== route.goalKey) startRoute(tile, memberId);
            }
          }
          const ids = new Set(
            snapshot.participants.map((participant) => participant.participationId),
          );
          for (const [id, view] of avatars) {
            if (!ids.has(id)) {
              invalidate();
              view.shadow?.destroy();
              view.image.destroy();
              view.name.destroy();
              view.speech?.badge.destroy();
              avatars.delete(id);
            }
          }
          for (const participant of snapshot.participants) {
            const frame = avatarFrame(
              assets,
              participant.appearance,
              participant.seatId ? 'sitting' : 'standing',
              participant.facing,
            );
            let view = avatars.get(participant.participationId);
            if (!view) {
              invalidate();
              const image = this.add
                .image(
                  participant.position.x,
                  participant.position.y,
                  studio ? avatarTexture : frame.key,
                )
                .setOrigin(
                  studio ? 24 / 48 : frame.footOrigin.x / frame.width,
                  gatherArt ? 58 / 64 : studio ? 43 / 48 : frame.footOrigin.y / frame.height,
                );
              const name = this.add
                .text(
                  participant.position.x,
                  participant.position.y - (studio ? 47 : 35),
                  participant.displayName,
                  {
                    fontFamily: 'Arial, sans-serif',
                    fontSize: compactHall ? '14px' : gatherArt ? '11px' : '10px',
                    resolution: gatherArt ? 2 : 1,
                    color: gatherArt ? '#ffffff' : '#26352e',
                    backgroundColor: gatherArt
                      ? participant.participationId === localParticipationId
                        ? '#224fb8'
                        : '#223148'
                      : '#fffdf0',
                    padding: { x: 3, y: 2 },
                  },
                )
                .setOrigin(0.5, 1);
              const localAvatar = participant.participationId === localParticipationId;
              view = {
                ...(gatherArt && {
                  shadow: this.add
                    .ellipse(participant.position.x, participant.position.y, 23, 8, 0x152438, 0.3)
                    .setDepth(4),
                }),
                image: image.setDepth(avatarDepth + participant.position.y),
                name: name.setDepth(avatarDepth + participant.position.y + 1),
                ...((orthogonalStudio || gatherArt) && {
                  playback: new AvatarPositionPlayback(
                    participant.position,
                    receivedAt,
                    gatherArt && localAvatar ? 60 : undefined,
                  ),
                }),
                motion: {
                  facing: participant.facing,
                  displayedFacing: participant.facing,
                  seated: !!participant.seatId,
                  movedAt: Number.NEGATIVE_INFINITY,
                  walkDistance: 0,
                  walkingSince: 0,
                  frame: -1,
                },
              };
              avatars.set(participant.participationId, view);
            }
            if (studio) {
              const motion = view.motion;
              const seated = participant.seatId !== null;
              const seatChanged = seated !== motion.seated;
              const last = view.playback?.latest();
              const jumped =
                last &&
                Math.hypot(last.x - participant.position.x, last.y - participant.position.y) >
                  tileSize * 2;
              const snap = seatChanged || seated || !!jumped || reduceMotion.matches;
              motion.facing =
                (participant.seatId && deskFacing.get(participant.seatId)) || participant.facing;
              motion.seated = seated;
              if (snap) {
                motion.displayedFacing = motion.facing;
                motion.movedAt = Number.NEGATIVE_INFINITY;
                motion.walkDistance = 0;
              }
              view.playback?.record(participant.position, receivedAt, snap);
              if (!view.playback || snap)
                displayPosition(
                  participant.participationId,
                  view,
                  participant.position.x,
                  participant.position.y,
                );
              if (snap) motion.movedAt = Number.NEGATIVE_INFINITY;
            } else {
              if (view.image.texture.key !== frame.key) {
                invalidate();
                view.image
                  .setTexture(frame.key)
                  .setOrigin(frame.footOrigin.x / frame.width, frame.footOrigin.y / frame.height);
              }
              displayPosition(
                participant.participationId,
                view,
                participant.position.x,
                participant.position.y,
              );
            }
            if (view.name.text !== participant.displayName) {
              invalidate();
              view.name.setText(participant.displayName);
            }
          }
          const local = snapshot.participants.find(
            ({ participationId }) => participationId === localParticipationId,
          );
          if (gatherArt) drawGatherLighting();
          else if (svgLayout) drawWorkspaceRoomVisuals(snapshot);
          if (local && bootstrap.layoutPreset) {
            const canvas = this.game.canvas;
            const { tx, ty } = pixelToTile(local.position);
            const tile = `${tx},${ty}`;
            if (canvas.dataset.localTile !== tile) canvas.dataset.localTile = tile;
          }
          updateCamera();
        };
        drawSnapshot(initialSnapshot);
        applySnapshot = drawSnapshot;
        ready();

        const keyboard = this.input.keyboard;
        const held = new Map<string, Phaser.Input.Keyboard.Key>();
        for (const code of ['LEFT', 'RIGHT', 'UP', 'DOWN', 'W', 'A', 'S', 'D']) {
          const key = keyboard?.addKey(code, false);
          key?.on('down', (_key: Phaser.Input.Keyboard.Key, event: KeyboardEvent) => {
            if (
              isInputPaused() ||
              event.repeat ||
              !parent.parentElement?.contains(document.activeElement)
            )
              return;
            event.preventDefault();
            held.set(code, _key);
          });
          key?.on('up', () => held.delete(code));
        }
        const isHeld = (code: string) => Boolean(held.get(code)?.isDown);
        const cardinal = new Map<string, readonly [number, number]>([
          ['LEFT', [-1, 0]],
          ['A', [-1, 0]],
          ['RIGHT', [1, 0]],
          ['D', [1, 0]],
          ['UP', [0, -1]],
          ['W', [0, -1]],
          ['DOWN', [0, 1]],
          ['S', [0, 1]],
        ]);
        let lastInputAt = 0;
        let lastDx = 0;
        let lastDy = 0;
        this.events.on('update', (time: number) => {
          const paused = isInputPaused();
          const focused = !paused && parent.parentElement?.contains(document.activeElement);
          let dx = focused
            ? Number(isHeld('RIGHT') || isHeld('D')) - Number(isHeld('LEFT') || isHeld('A'))
            : 0;
          let dy = focused
            ? Number(isHeld('DOWN') || isHeld('S')) - Number(isHeld('UP') || isHeld('W'))
            : 0;
          if (gatherArt && focused && held.size > 1) {
            const mostRecent = [...held.keys()].findLast(isHeld);
            const direction = mostRecent && cardinal.get(mostRecent);
            if (direction) [dx, dy] = direction;
          }
          if (studio) {
            const now = performance.now();
            for (const [id, view] of avatars) {
              const { image, motion, playback } = view;
              if (playback) {
                const confirmed = playback.latest();
                const position = reduceMotion.matches ? confirmed : playback.positionAt(now);
                // Use the heading of the visible segment while a newer server
                // turn is still buffered, then restore the confirmed heading.
                motion.displayedFacing =
                  !motion.seated && !reduceMotion.matches
                    ? playbackFacing(
                        image,
                        position,
                        position.x === confirmed.x && position.y === confirmed.y
                          ? motion.facing
                          : motion.displayedFacing,
                      )
                    : motion.facing;
                displayPosition(id, view, position.x, position.y);
              }
              const walking = time - motion.movedAt < (gatherArt ? 150 : 240);
              if (gatherArt) {
                // The standing frame also appears mid-stride. Sitting may keep
                // that frame, so apply the pose independently of frame changes.
                const origin = (motion.seated ? 53 : 58) / 64;
                if (image.originY !== origin) {
                  image.setOrigin(0.5, origin);
                  if (motion.seated) image.setCrop(0, 0, 32, 52);
                  else image.setCrop();
                  view.shadow?.setVisible(!motion.seated);
                  invalidate();
                }
              }
              const column = motion.seated
                ? 3
                : walking && !reduceMotion.matches
                  ? 1 + (Math.floor(motion.walkDistance / 20) % 2)
                  : 0;
              const facing = playback ? motion.displayedFacing : motion.facing;
              const walk = gatherAvatarFrames.walk[facing];
              const nextFrame = gatherArt
                ? walking && !motion.seated && !reduceMotion.matches
                  ? walk.sequence[
                      Math.floor(((time - motion.walkingSince) * walk.fps) / 1000) %
                        walk.sequence.length
                    ]!
                  : gatherAvatarFrames.idle[facing]
                : avatarRows[facing] * 4 + column;
              if (nextFrame !== motion.frame) {
                invalidate();
                image.setFrame(nextFrame);
                motion.frame = nextFrame;
              }
              if (id === localParticipationId) {
                const pose = motion.seated ? 'seated' : column ? 'walking' : 'idle';
                if (canvas.dataset.avatarPose !== pose) canvas.dataset.avatarPose = pose;
                if (canvas.dataset.avatarFacing !== facing) canvas.dataset.avatarFacing = facing;
              }
            }
          }
          if (gatherArt && follow && (paintPending || performance.now() < followUntil)) {
            const { x, y } = cameraCenter();
            canvas.dataset.cameraPan = `${x - mapWidth / 2},${y - mapHeight / 2}`;
          }
          if (speakerIds.size) drawSpeakers(time);
          if (paused) {
            showSeat();
            held.clear();
            dragStart = undefined;
            if (route) stopRoute('stopped');
            if (lastDx || lastDy) onMovement(0, 0);
            lastDx = 0;
            lastDy = 0;
            return;
          }
          if (gatherArt && !follow && (dx || dy) && zoomLevel > 1) {
            follow = true;
            updateCamera();
          }
          if ((dx || dy) && route) stopRoute('stopped');
          const self = currentSelf();
          if (route && self && !self.seatId) {
            const next = route.tiles[0];
            const enteredSeatTile =
              next &&
              route.seatId &&
              route.tiles.length === 1 &&
              keyFor(pixelToTile(self.position)) === keyFor(next);
            if (!next || enteredSeatTile) {
              // A moving member can cross into another tile before its next world update arrives.
              if (route.memberId && time - route.goalStableSince < 300) return;
              lastDx = 0;
              lastDy = 0;
              const seatId = route.seatId;
              stopRoute('nearby');
              if (seatId) actions.onSit?.(seatId);
              return;
            }
            if (
              route.lastPosition.x !== self.position.x ||
              route.lastPosition.y !== self.position.y
            ) {
              route.lastPosition = self.position;
              route.lastProgressAt = time;
            }
            const dxToCenter = (next.tx + 0.5) * tileSize - self.position.x;
            const dyToCenter = (next.ty + 0.5) * tileSize - self.position.y;
            if (Math.abs(dxToCenter) < 0.01 && Math.abs(dyToCenter) < 0.01) {
              route.tiles.shift();
              route.lastProgressAt = time;
            } else if (time - route.lastProgressAt > 4_500) {
              stopRoute('stopped');
            } else if (
              route.sentWaypoint !== next ||
              time - Math.max(route.sentAt, route.lastProgressAt) >= 650
            ) {
              // Normal movement sends one command per tile. Recover only when an
              // authoritative waypoint has stopped progressing or never started.
              route.sentAt = time;
              route.sentWaypoint = next;
              onMovement(0, 0, next);
            }
            return;
          }
          if (dx === 0 && dy === 0) {
            if (lastDx !== 0 || lastDy !== 0) onMovement(0, 0);
            lastDx = 0;
            lastDy = 0;
            return;
          }
          if (time - lastInputAt < 100 && (!gatherArt || (dx === lastDx && dy === lastDy))) return;
          lastInputAt = time;
          lastDx = dx;
          lastDy = dy;
          onMovement(dx as -1 | 0 | 1, dy as -1 | 0 | 1);
        });
      },
    },
  });
  const cleanup = createCommonsSceneCleanup(game, parent);
  const updateSnapshot = (snapshot: WorldSnapshot) => applySnapshot(snapshot);
  return {
    cleanup: () => {
      disposed = true;
      cleanup();
    },
    setFollow: (follow) => applyFollow(follow),
    zoomBy: (factor) => applyZoom(factor),
    showOverview: () => applyOverview(),
    navigate: (target) => applyNavigation(target),
    updateSnapshot,
    updateDesks: (desks) => applyDesks(desks),
    updateSpeakers: (ids) => applySpeakers(ids),
    updateAreas: (areas: ConversationAreas['areas']) => applyAreas(areas),
    updateRoomAccess: (access, entry) => applyRoomAccess(access, entry),
    updateRoomItems: (rooms) => applyRoomItems(rooms),
    updateMeetingZones: (zones: MeetingZones['zones']) => applyMeetingZones(zones),
    updateCurrentMeetingZone: (zone) => applyCurrentMeetingZone(zone),
  };
}

type Props = {
  navigationTarget?: NavigationTarget;
  actions?: SceneActions;
  bootstrap: OfficeBootstrapResponse;
  snapshot: WorldSnapshot;
  speakingIds: readonly string[];
  localParticipationId: string;
  onMovement: Movement;
  inputPaused?: boolean;
  conversationAreas: ConversationAreas['areas'];
  meetingZones: MeetingZones['zones'];
  roomAccess?: RoomAccess | null;
  roomAccessControls?: ReactNode;
  temporaryRoomItems?: TemporaryRoomItems | null;
  roomEntry?: RoomEntryRequest | undefined;
  personalDesks?: readonly OfficeDesk[];
  currentMeetingZone: MeetingZones['zones'][number] | null;
};

export function LiveCommonsScene({
  bootstrap,
  snapshot,
  speakingIds,
  localParticipationId,
  onMovement,
  inputPaused = false,
  conversationAreas,
  meetingZones,
  roomAccess,
  roomAccessControls,
  temporaryRoomItems,
  roomEntry,
  personalDesks,
  currentMeetingZone,
  navigationTarget,
  actions,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const currentActions = useRef(actions);
  currentActions.current = actions;
  const renderer = useRef<ReturnType<typeof mountScene> | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [follow, setFollow] = useState(bootstrap.layoutPreset === 'gather-hello-world');
  const firstSnapshot = useRef(snapshot);
  const latestSnapshot = useRef(snapshot);
  const latestSpeakers = useRef(speakingIds);
  const movement = useRef(onMovement);
  const latestAreas = useRef(conversationAreas);
  const firstAreas = useRef(conversationAreas);
  const latestDesks = useRef(personalDesks);
  latestDesks.current = personalDesks;
  const latestMeetingZones = useRef(meetingZones);
  const latestRoomAccess = useRef({ roomAccess, roomEntry });
  latestRoomAccess.current = { roomAccess, roomEntry };
  const latestRoomItems = useRef(temporaryRoomItems);
  latestRoomItems.current = temporaryRoomItems;
  const firstMeetingZones = useRef(meetingZones);
  const latestCurrentMeetingZone = useRef(currentMeetingZone);
  const firstCurrentMeetingZone = useRef(currentMeetingZone);
  latestSnapshot.current = snapshot;
  latestSpeakers.current = speakingIds;
  movement.current = onMovement;
  const paused = useRef(inputPaused);
  paused.current = inputPaused;
  latestAreas.current = conversationAreas;
  latestMeetingZones.current = meetingZones;
  latestCurrentMeetingZone.current = currentMeetingZone;

  useEffect(() => {
    const parent = document.createElement('div');
    parent.className = 'live-map-viewport';
    host.current?.appendChild(parent);
    let mounted: ReturnType<typeof mountScene> | undefined;
    try {
      mounted = mountScene(
        parent,
        bootstrap,
        firstSnapshot.current,
        localParticipationId,
        () => {
          setStatus('ready');
          setFollow(bootstrap.layoutPreset === 'gather-hello-world');
          renderer.current?.updateSnapshot(latestSnapshot.current);
          renderer.current?.updateSpeakers(latestSpeakers.current);
          renderer.current?.updateAreas(latestAreas.current);
          renderer.current?.updateMeetingZones(latestMeetingZones.current);
          renderer.current?.updateRoomAccess(
            latestRoomAccess.current.roomAccess ?? null,
            latestRoomAccess.current.roomEntry,
          );
          renderer.current?.updateRoomItems(latestRoomItems.current ?? null);
          renderer.current?.updateDesks(latestDesks.current ?? []);
          renderer.current?.updateCurrentMeetingZone(latestCurrentMeetingZone.current);
        },
        () => setStatus('error'),
        (dx, dy, waypoint) => movement.current(dx, dy, waypoint),
        () => paused.current,
        firstAreas.current,
        firstMeetingZones.current,
        firstCurrentMeetingZone.current,
        {
          onSit: (id) => currentActions.current?.onSit?.(id),
          onStand: () => currentActions.current?.onStand?.(),
          onSelect: (id, trigger) => currentActions.current?.onSelect?.(id, trigger),
          onNavigationResult: (id, result) =>
            currentActions.current?.onNavigationResult?.(id, result),
          onManualCamera: () => setFollow(false),
        },
      );
      renderer.current = mounted;
    } catch {
      setStatus('error');
    }
    return () => {
      renderer.current = null;
      if (mounted) mounted.cleanup();
      else parent.remove();
    };
  }, [bootstrap]);

  useEffect(() => {
    renderer.current?.navigate(navigationTarget);
  }, [navigationTarget]);

  useEffect(() => {
    renderer.current?.updateSnapshot(snapshot);
  }, [snapshot]);

  useEffect(() => {
    renderer.current?.updateSpeakers(speakingIds);
  }, [speakingIds]);

  useEffect(() => {
    renderer.current?.updateAreas(conversationAreas);
  }, [conversationAreas]);

  useEffect(() => {
    renderer.current?.updateDesks(personalDesks ?? []);
  }, [personalDesks]);

  useEffect(() => {
    renderer.current?.updateMeetingZones(meetingZones);
  }, [meetingZones]);

  useEffect(() => {
    renderer.current?.updateRoomAccess(roomAccess ?? null, roomEntry);
  }, [roomAccess, roomEntry]);

  useEffect(() => {
    renderer.current?.updateRoomItems(temporaryRoomItems ?? null);
  }, [temporaryRoomItems]);

  useEffect(() => {
    renderer.current?.updateCurrentMeetingZone(currentMeetingZone);
  }, [currentMeetingZone]);

  return (
    <div className="live-commons-scene">
      {(status !== 'ready' || bootstrap.layoutPreset !== 'gather-hello-world') && (
        <p className="commons-scene-status" role="status">
          {status === 'loading'
            ? 'Loading live office…'
            : status === 'error'
              ? 'Could not load the approved office map.'
              : bootstrap.layout
                ? 'Click to walk. Scroll to zoom and drag to pan. Press E at a chair.'
                : 'Live office map. Use arrow keys or WASD to move.'}
        </p>
      )}
      {bootstrap.layoutPreset &&
        bootstrap.layoutPreset !== 'gather-hello-world' &&
        status === 'ready' && (
          <div className="workspace-camera-toolbar" role="group" aria-label="Map view">
            <button
              type="button"
              className="dashboard-secondary workspace-camera-control"
              aria-pressed={follow}
              onClick={() => {
                renderer.current?.setFollow(!follow);
                setFollow(!follow);
                host.current?.focus();
              }}
            >
              {follow ? 'Show overview' : 'Follow me'}
            </button>
            <button
              type="button"
              className="dashboard-secondary"
              aria-label="Zoom out"
              onClick={() => renderer.current?.zoomBy(1 / 1.25)}
            >
              −
            </button>
            <button
              type="button"
              className="dashboard-secondary"
              aria-label="Zoom in"
              onClick={() => renderer.current?.zoomBy(1.25)}
            >
              +
            </button>
            <button
              type="button"
              className="dashboard-secondary"
              onClick={() => renderer.current?.showOverview()}
            >
              Fit map
            </button>
          </div>
        )}
      <div
        className="commons-scene-host"
        role="group"
        tabIndex={0}
        aria-label="Live Commons office map with server-positioned participants"
        aria-description={
          bootstrap.layoutPreset === 'gather-hello-world'
            ? 'Double-click a destination or use the arrow keys or WASD to move. Press E at a chair.'
            : undefined
        }
        onPointerDown={(event) => {
          if (!(event.target instanceof Element && event.target.closest('.room-access-overlay')))
            event.currentTarget.focus();
        }}
        ref={host}
      >
        {roomAccessControls}
      </div>
    </div>
  );
}
