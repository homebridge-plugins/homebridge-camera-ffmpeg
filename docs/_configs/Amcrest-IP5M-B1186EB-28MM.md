---
title: Amcrest IP5M-B1186EB-28MM
comment: with motion and doorbell events
author: irctrakz
date: 2023-11-11
---
**Homebridge Config**

```json
{
	"platform": "Camera-ffmpeg",
	"name": "Camera FFmpeg",
	"porthttp": 8090,
	"localhttp": true,
	"cameras": [
		{
			"name": "Front Door Cam",
			"manufacturer": "Amcrest",
			"motion": true,
			"doorbell": true,
			"motionDoorbell": true,
			"switches": false,
			"motionTimeout": 0,
			"videoConfig": {
				"source": "-fflags nobuffer -fflags discardcorrupt -rtsp_transport tcp -analyzeduration 0 -probesize 32 -i rtsp://USERNAME:PASSWORD@CAMERA-IP:554/cam/realmonitor?channel=1&subtype=0",
				"stillImageSource": "-analyzeduration 0 -probesize 32 -i http://USERNAME:PASSWORD@CAMERA-IP/cgi-bin/snapshot.cgi?channel=1",
				"packetSize": 940,
				"maxStreams": 4,
				"maxWidth": 1920,
				"maxHeight": 1080,
				"maxBitrate": 4096,
				"maxFPS": 30,
				"vcodec": "copy",
				"audio": false,
				"debug": false
			}
		}
	]
}
```

**Additional Information**

Motion events come from [homebridge-dahua-alerts](https://www.npmjs.com/package/homebridge-dahua-alerts), which calls this plugin's HTTP server. With `motionDoorbell`, motion also rings the doorbell, so HomeKit devices such as an Apple TV show a video notification. The dahua-alerts configuration:

```json
{
	"platform": "dahua-alerts",
	"homebridgeCameraFfmpegHttpPort": 8090,
	"useHttp": true,
	"cameras": [
		{
			"index": 0,
			"cameraName": "Front Door Cam",
			"cameraCredentials": {
				"host": "CAMERA-IP",
				"user": "USERNAME",
				"pass": "PASSWORD",
				"useHttp": true
			}
		}
	]
}
```
