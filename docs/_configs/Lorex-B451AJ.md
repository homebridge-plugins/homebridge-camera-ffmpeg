---
title: Lorex 2K Video Doorbell (B451AJ)
author: rjoesmith
date: 2022-12-23
---
**Homebridge Config**

```json
{
	"name": "Doorbell",
	"videoConfig": {
		"source": "-rtsp_transport tcp -re -i rtsp://admin:PASSWORD@DOORBELL-IP:554",
		"audio": true
	}
}
```

**Additional Information**

Set the doorbell's password in the Lorex Home app first.
