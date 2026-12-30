---
layout: page
---
[![Homebridge Camera FFmpeg]({{ site.baseurl }}/assets/readme-header.svg)](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg)

[![npm](https://badgen.net/npm/v/@homebridge-plugins/homebridge-camera-ffmpeg) ![npm](https://badgen.net/npm/dt/@homebridge-plugins/homebridge-camera-ffmpeg)](https://www.npmjs.com/package/@homebridge-plugins/homebridge-camera-ffmpeg) [![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/@homebridge-plugins/homebridge-camera-ffmpeg.json&style=flat)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)

[Homebridge](https://homebridge.io) Plugin Providing [FFmpeg](https://www.ffmpeg.org)-based Camera Support

Brings IP cameras, doorbells, USB cameras and anything else FFmpeg can read to the Apple Home app. Install it from the Homebridge UI, then add cameras on its settings page. The [README](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg#readme) has the requirements and a quick start.

- [The settings page]({{ site.baseurl }}/settings/): every tab, the preview, Plugin Settings.
- [Config Reference]({{ site.baseurl }}/configuration/): every key, with examples, hardware encoding, FFmpeg motion detection.
- [ONVIF]({{ site.baseurl }}/onvif/): finding and linking cameras, and their own motion and doorbell events.
- [Motion]({{ site.baseurl }}/automation/): MQTT, HTTP, switches and helper plugins.
- [Tested configurations]({{ site.baseurl }}/configs/): what works for other users, and how to share yours.
- [Watching in the Homebridge UI]({{ site.baseurl }}/configuration/#watching-in-the-homebridge-ui): camera tiles and live view in the Homebridge UI 5.31 and later, what they need and what they cost.
- [Troubleshooting]({{ site.baseurl }}/troubleshooting/): when the Home app cannot add a camera, live view does not start, or HomeKit Secure Video does not record.
- [Requirements]({{ site.baseurl }}/requirements/): what each feature needs of Homebridge, Node.js, FFmpeg and the Homebridge UI, and what happens without it.
