---
title: Hikvision DVR DS-7208HQHI-K1
author: saadsalmans
date: 2023-08-19
---
**Homebridge Config**

```json
{
	"name": "Camera 1",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@DVR-IP:554/Streaming/Channels/101",
		"stillImageSource": "-i http://USERNAME:PASSWORD@DVR-IP/ISAPI/Streaming/channels/101/picture",
		"maxStreams": 2,
		"maxWidth": 960,
		"maxHeight": 576,
		"maxFPS": 22,
		"audio": false
	}
}
```

**Additional Information**

If the RTSP stream shows grey video, log in to the DVR, go to Network → Advanced Settings → Platform Access, and turn it off and on again.
