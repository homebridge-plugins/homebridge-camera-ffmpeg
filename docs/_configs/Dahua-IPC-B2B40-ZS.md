---
title: Dahua IPC-B2B40-ZS
author: JacekKac
date: 2022-04-10
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"manufacturer": "Dahua",
	"model": "IPC-B2B40-ZS",
	"firmwareRevision": "2.622.0000000.5.R",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP:554/cam/realmonitor?channel=1&subtype=0",
		"stillImageSource": "-i http://USERNAME:PASSWORD@CAMERA-IP/onvifsnapshot/media_service/snapshot?channel=1&subtype=1",
		"vcodec": "copy"
	}
}
```

**Additional Information**

- Set the camera's stream to H.264, so the plugin can pass it through with `"vcodec": "copy"` instead of re-encoding it.
- Enable ONVIF in the camera's network settings.
- Use the ONVIF snapshot URL above for still images. `/cgi-bin/snapshot.cgi` was unstable with this camera.
