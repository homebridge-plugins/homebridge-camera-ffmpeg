/**
 * What the running plugin tells its settings page of a camera: see cameraStatus.ts. Types only, as
 * the page runs in a browser.
 */

/**
 * Where a snapshot came from: `address`, the camera's own picture address; `still`, what FFmpeg
 * fetched from `stillImageSource`; `posted`, a picture posted to the plugin; `running`, video that
 * runs anyway, such as the prebuffer's; `feed`, the snapshot feed; `video`, a connection of its own.
 */
export type SnapshotKind = 'address' | 'still' | 'posted' | 'running' | 'feed' | 'video'

/** All times are ISO 8601, and all counts are since the plugin started. */
export interface CameraStatus {
  /** Where the Home app's snapshots come from, since when; `failing` once one failed, until one works. */
  snapshot?: { from?: SnapshotKind, since?: string, failing?: string }
  /** When motion last started, and the doorbell was last pressed. */
  motion?: string
  doorbell?: string
  /** The camera's ONVIF events: their state, since when, and how often they were lost. */
  events?: { state: 'connecting' | 'listening' | 'lost' | 'no-events' | 'stopped', since: string, losses: number }
  /** Recordings that gave video, and that stayed empty. */
  recordings?: { recorded: number, empty: number, last?: string, lastEmpty?: string }
  /** Recordings and live views whose video arrived broken, as it does when the network loses packets. */
  broken?: { runs: number, last: string }
}
