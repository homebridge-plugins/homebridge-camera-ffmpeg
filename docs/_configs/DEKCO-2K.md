---
title: DEKCO 2K
author: m-messiah
date: 2023-02-01
---
**Homebridge Config**

```json
{
	"name": "Camera",
	"manufacturer": "DEKCO",
	"model": "2K",
	"videoConfig": {
		"source": "-i rtsp://USERNAME:PASSWORD@CAMERA-IP:8554/Streaming/Channels/101",
		"audio": true
	}
}
```

**Additional Information**

The URL comes from [iSpyConnect](https://www.ispyconnect.com/camera/dekco). The camera's still image URL did not work, so snapshots come from the video stream, and the preview takes a while to load.
