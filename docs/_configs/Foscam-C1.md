---
title: Foscam C1
author: GcoGr
date: 2022-04-05
---
**Homebridge Config**

```json
{
	"name": "Foscam C1",
	"manufacturer": "Foscam",
	"model": "C1",
	"firmwareRevision": "1.9.3.18_2.52.2.50",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP/videoMain",
		"stillImageSource": "-i http://CAMERA-IP:88/cgi-bin/CGIProxy.fcgi?cmd=snapPicture2&usr=USERNAME&pwd=PASSWORD",
		"maxFPS": 15,
		"maxBitrate": 100
	}
}
```

**Additional Information**

Works with all of the author's Foscam C1 cameras, based on the configurations for other Foscam models.
