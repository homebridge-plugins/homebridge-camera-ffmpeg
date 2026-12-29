<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-header-dark.svg">
    <img src="docs/assets/readme-header.svg" alt="Homebridge Camera FFmpeg" width="527" height="72">
  </picture>
</h1>

[![npm](https://badgen.net/npm/v/@homebridge-plugins/homebridge-camera-ffmpeg) ![npm](https://badgen.net/npm/dt/@homebridge-plugins/homebridge-camera-ffmpeg)](https://www.npmjs.com/package/@homebridge-plugins/homebridge-camera-ffmpeg) [![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/@homebridge-plugins/homebridge-camera-ffmpeg.json&style=flat)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)

[Homebridge](https://homebridge.io) Plugin Providing [FFmpeg](https://www.ffmpeg.org)-based Camera Support

Brings IP cameras, doorbells, USB cameras and anything else FFmpeg can read to the Apple Home app.

## What It Does

- Live view in the Home app, with sound, and, as an experimental feature, talking back through the camera's speaker.
- Snapshots, from the camera's own picture address or from its video.
- A motion sensor and a doorbell, triggered by the camera's own detection through ONVIF, by MQTT messages, by HTTP requests, by switches in the Home app, or by FFmpeg watching the picture.
- HomeKit Secure Video recording.
- Video converted in Homebridge with the CPU or a graphics chip, or passed through when the camera already sends H.264.
- A settings page that finds cameras on your network, knows the addresses of many camera models, and shows a preview of what HomeKit will get before you save.

## Requirements

- Homebridge 1.9 or 2.x.
- Node.js 22 (22.12 or later), 24 or 26.
- A camera FFmpeg can read: RTSP, HTTP, a USB camera or a file.
- For recording: a home hub (an Apple TV or a HomePod) and an iCloud+ plan.

[Requirements](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/requirements/) lists what each feature needs, such as HomeKit's newer camera form, and what happens without it.

## Install

In the [Homebridge UI](https://github.com/homebridge/homebridge-config-ui-x), open **Plugins**, search for **Homebridge Camera FFmpeg** and install `@homebridge-plugins/homebridge-camera-ffmpeg`. The old, unscoped `homebridge-camera-ffmpeg` package no longer gets updates.

From a terminal, on a Homebridge installed as a service: `hb-service add @homebridge-plugins/homebridge-camera-ffmpeg` (with `sudo` on Linux).

## Set Up a Camera

Open the plugin's settings in the Homebridge UI. Each camera has its own page, with its settings on seven tabs, and **START PREVIEW** shows what HomeKit will get from it.

![The settings of a camera, with its preview playing](docs/assets/settings-editor.png)

Select **ADD CAMERA** for one of three ways to add a camera:

- **Search your network**: SEARCH WITH ONVIF finds the cameras on your network that answer ONVIF, signs in, and reads their stream addresses for you.
- **Find your camera's model**: a search of 154 camera models and brand address patterns from the [configurations users shared](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/configs/). Enter the camera's address, user name and password, and the page writes the stream addresses.
- **Enter the address yourself**: ENTER MANUALLY takes the address as fields, as a pasted URL, or as FFmpeg options.

![Add a Camera, with a search for a camera model](docs/assets/settings-add-camera.png)

Watch the preview before you add the camera. It plays in the browser:

- Over HTTPS, or on the Homebridge computer itself, it uses the browser's own video decoder (**Hardware decoder**).
- Over plain HTTP, which is how most people open the Homebridge UI, it uses a decoder that runs in the page (**Browser decoder**).
- When neither can play the video, it shows a **Compatibility view**: about ten pictures a second, made by Homebridge.

Then select **SAVE**, and restart Homebridge, or the plugin's child bridge, for the change to take effect. See [the settings page](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/settings/) for every tab.

## Add It to the Home App

Each camera is its own accessory, not part of the Homebridge bridge. In the Home app, add each camera separately with the setup code that Homebridge shows in its log. Version 4 no longer reads the `unbridge` option; a camera that an older version put on the bridge stays bridged until its cached accessory is removed.

## Motion and Doorbell

On the **Motion & Doorbell** tab, turn on the **Motion sensor** or the **Doorbell**, then choose what triggers them:

- **The camera's own detection (ONVIF)**: the camera reports motion and presses of its doorbell button. **CHOOSE EVENTS…** shows what it sends, live. See [ONVIF](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/onvif/).
- **MQTT message** and **HTTP request**: for cameras and other systems that send their own alerts. See [MQTT](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/mqtt.html) and [HTTP](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/http.html).
- **Switches in the Home app**: for automations and people.
- **Video analysis in Homebridge**: FFmpeg looks for motion in the camera's small stream. It runs all the time, so use it only when the camera offers nothing else.

**SEND TEST MOTION** and **RING TEST DOORBELL** send an event to the running plugin.

![The Motion & Doorbell tab](docs/assets/settings-motion.png)

## Recording

On the **Recording** tab, turn on **Record with HomeKit Secure Video**. The tab lists what recording needs: a motion sensor or doorbell with a trigger, a home hub and an iCloud+ plan. After saving, turn recording on for the camera in the Home app. **Start clips a few seconds before the event** keeps reading the camera while recording is on, with one extra FFmpeg process per camera.

## Config Example

The settings page writes the config for you. A camera needs only a name and a stream address:

```json
{
  "platform": "Camera-ffmpeg",
  "cameras": [
    {
      "name": "Front Door",
      "videoConfig": {
        "source": "-rtsp_transport tcp -i rtsp://username:password@192.168.1.20:554/stream1"
      }
    }
  ]
}
```

## Documentation

- [The settings page](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/settings/): every tab, the preview, Plugin Settings.
- [Config Reference](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/configuration/): every key, with examples, hardware encoding, FFmpeg motion detection.
- [ONVIF](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/onvif/): finding and linking cameras, and their own motion and doorbell events.
- [Motion](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/automation/): MQTT, HTTP, switches and helper plugins.
- [Tested configurations](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/configs/): what works for other users. To add yours, use **Share a Working Configuration** under Help in the plugin's settings.
- [Watching in the Homebridge UI](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/configuration/#watching-in-the-homebridge-ui): camera tiles and live view in the Homebridge UI 5.31 and later, what they need and what they cost.
- [Troubleshooting](https://homebridge-plugins.github.io/homebridge-camera-ffmpeg/troubleshooting/): when the Home app cannot add a camera, live view does not start, or HomeKit Secure Video does not record.
- [Changelog](CHANGELOG.md).

## Development

```sh
git clone https://github.com/homebridge-plugins/homebridge-camera-ffmpeg.git
cd homebridge-camera-ffmpeg
npm install
npm run build
npm test
npm run lint
```

`npm run ui:dev` opens the settings page in a browser, with a stand-in for the Homebridge UI, for work on the page. The video decoder the preview loads is built by `scripts/build-libav.sh`; see [THIRD-PARTY.md](THIRD-PARTY.md).

## License

[Apache-2.0](LICENSE).

## Credit

Homebridge Camera FFmpeg is based on code originally written by [Khaos Tian](https://github.com/KhaosT).

The logo is derived from the FFmpeg logo. This plugin is not affiliated with or endorsed by the FFmpeg project; FFmpeg is a trademark of Fabrice Bellard.
