---
title: Helper Plugins
order: 5
---
Because many cameras do not natively support MQTT or HTTP calls in the format Homebridge Camera FFmpeg uses, additional plugins have been written by various developers to add support for methods used by various cameras. 

#### Helper Plugins

- [homebridge-ftp-motion](https://www.npmjs.com/package/homebridge-ftp-motion) by Sunoo: Any camera that supports uploading to FTP.
- [homebridge-smtp-motion](https://www.npmjs.com/package/homebridge-smtp-motion) by Sunoo: Any camera that can send emails over SMTP.
- [homebridge-dahua-alerts](https://www.npmjs.com/package/homebridge-dahua-alerts) by kushagharahi: Cameras made by Dahua or Lorex.
- [@balansse/homebridge-vivint](https://www.npmjs.com/package/@balansse/homebridge-vivint) by balansse: Cameras made by Vivint.

#### Hikvision

Hikvision cameras need no helper plugin. Three ways to pass on their motion events, fastest first:

1. **HTTP.** Set `porthttp` in the plugin config, and `motion: true` for the camera. On the camera, open Configuration > Network > Advanced Settings > *HTTP Listening* (*Alarm Server* on some models), and point it at `http://<homebridge-ip>:<porthttp>/motion?Camera%20Name`, with the camera's `name` from your config, URL-encoded. Add `&token=YOUR_TOKEN` if you set `tokenhttp`. Then enable *Notify Surveillance Center* in the linkage of the camera's motion detection. Each event the camera sends counts as motion, and `motionTimeout` resets the sensor. See [HTTP-based Automation]({{ site.baseurl }}/automation/http.html).
2. **Email**, with [homebridge-smtp-motion](https://www.npmjs.com/package/homebridge-smtp-motion).
3. **Node-RED and MQTT**, with [node-red-contrib-hikvision-ultimate](https://flows.nodered.org/node/node-red-contrib-hikvision-ultimate) publishing the camera name to the `motionTopic` of the camera. See [MQTT-based Automation]({{ site.baseurl }}/automation/mqtt.html).

If you know of any additional plugins that add support for other cameras, please [open an Issue](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/issues) and it will be added to this list.
