import { CAMERA_MODE_STORAGE_KEY } from '../constants.js';

/**
 * The office camera's mode, remembered per browser (localStorage).
 *
 * - `player`: the camera follows the Player wherever it walks.
 * - `free`: the camera ignores the Player — panned by hand, or following a
 *   clicked agent, as in an office without a Player.
 *
 * An office that draws no Player (read-only, the phone shell) behaves as
 * `free` whatever is stored: `OfficeState.cameraFollowTarget` decides that.
 */
export type CameraMode = 'player' | 'free';

/** The mode a stored value names: `free` only for exactly "free", `player` (the default) for anything else. */
export function parseCameraMode(raw: string | null): CameraMode {
  return raw === 'free' ? 'free' : 'player';
}

/** The mode this browser remembers; `player` when it remembers none or localStorage can't be read. */
export function loadCameraMode(): CameraMode {
  try {
    return parseCameraMode(localStorage.getItem(CAMERA_MODE_STORAGE_KEY));
  } catch {
    return parseCameraMode(null);
  }
}

/** Remember the mode for this browser. A localStorage that refuses the write is ignored: the mode then lasts until reload. */
export function saveCameraMode(mode: CameraMode): void {
  try {
    localStorage.setItem(CAMERA_MODE_STORAGE_KEY, mode);
  } catch {
    // No storage (private mode, a sandboxed webview): nothing to remember.
  }
}
