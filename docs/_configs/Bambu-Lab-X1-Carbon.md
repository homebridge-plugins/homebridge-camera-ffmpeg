---
title: Bambu Lab X1 Carbon
comment: camera inside the 3D printer
author: jocamero
date: 2024-02-22
---
**Homebridge Config**

```json
{
	"name": "X1 Carbon",
	"manufacturer": "Bambu Lab",
	"model": "X1 Carbon",
	"videoConfig": {
		"source": "-i rtsps://bblp:ACCESS-CODE@PRINTER-IP/streaming/live/1"
	}
}
```

**Additional Information**

The user name is always `bblp`. `ACCESS-CODE` is the printer's LAN access code: on current firmware it is on the printer's display under Settings (the hex nut icon) → General, in green text, not on the Network page shown in Bambu's wiki.
