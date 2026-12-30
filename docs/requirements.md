---
layout: page
title: Requirements
permalink: /requirements/
---
What the plugin needs, and what each feature needs beyond that. Where something is missing, the plugin does without the feature, or does it another way, and says so in the log; it never stops for it.

### Every Camera

- **Homebridge 1.9 or later, or 2.x**, with the HAP-NodeJS it brings.
- **Node.js 22.12 or later, 24 or 26.**
- **FFmpeg.** The plugin comes with its own: ffmpeg-for-homebridge 2.2.2, which is FFmpeg 8.0. Another one, set with Use a different FFmpeg in Plugin Settings (`videoProcessor`), works from FFmpeg 4.4 on, with the differences below.
- **The Homebridge UI** for the settings page: 5.x, or 4.80 on Node.js 22.

The plugin asks the FFmpeg in use for its options once at start-up, never by its version number, and adapts to what it lacks. A camera in HomeKit's newer form that talks back through FFmpeg is set up once FFmpeg has answered, at most 3 seconds after Homebridge finished launching; one that has not answered by then is taken to have what the FFmpeg that comes with the plugin has. A script set as `videoProcessor` that does not answer as FFmpeg is used as before.

### By Feature

- **The standard camera form**: live view, snapshots, HomeKit Secure Video, motion and doorbell, and talking back.
  - Needs: Homebridge 1.9 (HAP-NodeJS 0.12) and FFmpeg 4.4.
- **[HomeKit's newer camera form]({{ site.baseurl }}/configuration/#homekits-newer-camera-form-ios-27)** (`"homekitForm": "modern"`).
  - Needs: Homebridge 2.6 (HAP-NodeJS 2.4.0), and so Node.js 22.20, as Homebridge 2.6 does; FFmpeg 4.4; a camera that sends H.265; a motion sensor or doorbell; every Apple device and home hub in the home on version 27 or later.
  - With less: with an older Homebridge, the camera stays in the standard form, and the log says why. An Apple device on an older version cannot use the camera: HomeKit does not fall back to the standard form for it.
- **Talking back in the newer form.**
  - Needs: FFmpeg 5.0, for `-localaddr` on its SDP input, which keeps the viewer's voice on this computer. The voice is SRTP, which FFmpeg's SDP input reads in every version the plugin supports, as the standard form's talking back does.
  - With less: the camera has no speaker in HomeKit, and the log says that talking back needs FFmpeg 5.0 or later. FFmpeg 4.4 would take the voice from every network the computer is on.
- **The prebuffer stops while the camera is switched off in the Home app.**
  - Needs: Homebridge 2.6 (HAP-NodeJS 2.4.0).
  - With less: the prebuffer runs while recording is on, as in 4.4.0.
- **Turning off Record Audio during a recording takes the sound out of the rest of it.**
  - Needs: Homebridge 2.6 (HAP-NodeJS 2.4.0).
  - With less: the sound stays in until the recording ends.
- **The snapshot feed for the Homebridge UI's camera tiles.**
  - Needs: the Homebridge UI 5.31, which asks for the tiles' snapshots, and FFmpeg 4.4.
  - With less: FFmpeg 4.4 and 5.0 have no `-fps_mode`, which came with 5.1, so the feed uses `-vsync passthrough` in its place, and the log says so once. FFmpeg 9 has `-fps_mode` only.
- **[The camera's own snapshot]({{ site.baseurl }}/configuration/#most-important-parameters)**, from a `stillImageSource` URL, plain or in FFmpeg's form such as `-i http://…`, or the picture address a camera linked to ONVIF gives.
  - Needs: a URL that answers with a JPEG, over `http://`, or over `https://` with a certificate Node.js trusts.
  - With less: FFmpeg fetches a `stillImageSource` URL, as before 4.5.0, as it is written, and the log says why; a picture address from ONVIF is not used, and snapshots come from the video.
  - Going back to a version before 4.5.0: a `stillImageSource` without a user name and password that the plugin signs in to with the camera's ONVIF ones, as the settings page writes it from 4.5.0, gets no picture there. Put them in the URL, as `-i http://user:password@…`, or leave it empty.
- **[Camera tiles and live view in the Homebridge UI]({{ site.baseurl }}/configuration/#watching-in-the-homebridge-ui).**
  - Needs: the Homebridge UI 5.31, Homebridge in insecure mode, and the UI's camera setting on.
- **HomeKit Camera Type on the settings page.**
  - Needs: Homebridge 2.6 (HAP-NodeJS 2.4.0), and the plugin restarted since it was updated, so that `runtime.json` says what the running Homebridge has.
  - With less: the Recording tab offers no HomeKit Camera Type, and says why for a camera set to Modern. The classic form shows `homekitForm` and `tiers` with every Homebridge.

### Checked With

- Homebridge 1.9.0 (HAP-NodeJS 0.12.3), 1.11.4 (0.14.3), 2.0.2 (2.1.6), 2.5.1 (2.3.1) and 2.6.0 (2.4.0): the plugin's tests run against each one's HAP-NodeJS. Homebridge 1.11.4, 2.5.1 and 2.6.0-beta.36 started the plugin from its package, with a camera in each form, on Node.js 22.12 and 26, and Homebridge 2.6.0 on Node.js 26; Homebridge 2.6 needs Node.js 22.20.
- FFmpeg 4.4, 5.0.1, 6.1.2, 7.0.2, 7.1.1, 8.0 and 9.1, for every FFmpeg command that 4.5.0 adds or changes. FFmpeg 5.1 was not available to check. Some were run with FFmpeg 8.0 only: the one that puts the camera's own snapshot through `videoFilter`, reading it on stdin as the plugin has long resized a posted picture, the recording commands with `-fpsmax` or `recordingCopy`, and FFmpeg motion detection, which now has a score written for every keyframe. An FFmpeg older than 4.4, which has no `-fpsmax`, keeps `-r`.
- The settings page in the Homebridge UI 4.80.0 (on Node.js 22.12), 5.30.2 and 5.31.0-beta.30, with saves from the page and from the classic form, and 5.31.0, with a save from the page.
- Camera tiles and live view in the Homebridge UI 5.31.0 with Homebridge 2.6.0, in Chrome on the Mac that ran them: a camera in the standard form, copied and encoded, and one in the newer form, straight from Homebridge and converted by the UI. The cameras were video files, not real ones.
- npm 10, 11 and 12, for the install script of the plugin's FFmpeg: see [the log line about the FFmpeg that comes with the plugin]({{ site.baseurl }}/troubleshooting/#the-log-says-the-ffmpeg-that-comes-with-the-plugin-is-not-installed).

### The Settings Page in the Browser

The settings page runs in every browser the Homebridge UI supports, the last two versions of each. The preview picks a decoder by what the browser has: the browser's own (Hardware decoder) over HTTPS or on the Homebridge computer, one that runs in the page (Browser decoder) over plain HTTP, and pictures made by Homebridge (Compatibility view) when neither can play the video.
