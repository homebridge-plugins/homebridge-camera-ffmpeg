---
title: Hikvision DS-2CD2532F-IS / DS-2CD2532F-IWS
author: yudokubos
date: 2022-10-19
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"manufacturer": "Hikvision",
	"model": "DS-2CD2532F-IWS",
	"firmwareRevision": "V5.2.5 build 141201",
	"motion": true,
	"switches": true,
	"videoConfig": {
		"source": "-rtsp_transport tcp -re -i rtsp://USERNAME:PASSWORD@CAMERA-IP/Streaming/Channels/1",
		"stillImageSource": "-i http://USERNAME:PASSWORD@CAMERA-IP/Streaming/channels/1/picture",
		"maxStreams": 2,
		"maxWidth": 1280,
		"maxHeight": 720,
		"maxFPS": 15,
		"maxBitrate": 4000,
		"packetSize": 376,
		"audio": true,
		"debug": false
	}
}
```

**Additional Information**

Motion events come from [homebridge-ftp-motion](https://www.npmjs.com/package/homebridge-ftp-motion).

Also reported to work with the DS-2CD2042WD-I. Newer Hikvision cameras, such as the DS-2CD2086G2-I, no longer serve the snapshot URL: leave `stillImageSource` out, and the plugin takes snapshots from the video stream.
