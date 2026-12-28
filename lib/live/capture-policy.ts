import type { SiteRecording } from '../contest-site-types';
import { siteRecording } from '../recording';
import type { Tdoc } from 'hydrooj';
import { enabled as featureEnabled } from '../contest-features';
import { desktopId } from '../desktop-access';
import type { CaptureSettings } from './capture';
import { relayEnabled } from './video-relay';

export const CAMERA_HEARTBEAT_MS = 30_000;
export const CAMERA_GRANT_MS = 75_000;

export function effective(settings: CaptureSettings, tdoc: Tdoc): CaptureSettings {
    const { recording } = settings;
    return { ...settings, enabled: settings.enabled && featureEnabled(tdoc, 'capture'),
        allowBroadcast: settings.allowBroadcast !== false && featureEnabled(tdoc, 'live'),
        screenDuringContest: settings.screenDuringContest && featureEnabled(tdoc, 'live'),
        recording: { ...recording,
            archive: { ...recording.archive, enabled: relayEnabled() && recording.archive.enabled && featureEnabled(tdoc, 'recording') },
            clips: { ...recording.clips, enabled: relayEnabled() && recording.clips.enabled && featureEnabled(tdoc, 'reactions') },
        } };
}

export function captureAtSite<T extends CaptureSettings>(settings: T, mode?: SiteRecording): T {
    return { ...settings, recording: siteRecording(settings.recording, settings.monitorOnly ? 'off' : mode) };
}

export function cameraPolicy(t: Tdoc, settings: CaptureSettings & { relayMissing?: boolean }, rear: boolean) {
    if (!featureEnabled(t, 'capture') || (!settings.enabled && !settings.relayMissing)) return null;
    const recording = !settings.monitorOnly && (settings.recording.archive.enabled || settings.recording.clips.enabled);
    return {
        rear, webcam: settings.webcam, audio: settings.webcam && settings.webcamAudio,
        archive: recording && settings.recording.archive.enabled, clips: recording && settings.recording.clips.enabled,
        recording, broadcast: !settings.monitorOnly && settings.allowBroadcast !== false,
        relay: relayEnabled(), blocked: !!settings.relayMissing || (recording && !relayEnabled()),
    };
}
export const signature = (p: ReturnType<typeof cameraPolicy>) => desktopId(JSON.stringify(p));
