---
title: Lorex Fusion NVR N845A62
author: jdubya315
date: 2023-08-21
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@NVR-IP:554/cam/realmonitor?channel=1&subtype=1",
		"vcodec": "libx264",
		"audio": true
	}
}
```

**Additional Information**

With newer H.265 cameras, video only shows with `subtype=1` (the substream). Change `channel` for each camera.
