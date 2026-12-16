---
title: HTTP-based Automation
order: 3
---
### Setup

Set `porthttp` in your config to be whatever port you want the HTTP server to listen on. The server will not start without this set.

### Usage

To trigger the motion sensor make an HTTP request to `http://hostname:port/motion?Camera%20Name` where the 'Camera%20Name' is the URL encoded name of the camera (so, for example, a space becomes %20).

If you make an HTTP call to `http://hostname:port/motion/reset?Camera%20Name` it will reset the motion sensor. If you plan to use this function, it is recommended to set `motionTimeout` under the camera to `0` to disable the automatic reset of the motion sensor.

Doorbell activation is also available by making a call to `http://hostname:port/doorbell?Camera%20Name`.

Both GET and POST requests work. Anything a camera sends in the body of a POST is ignored.

### Security

By default, every device on your network can trigger the motion sensor or the doorbell, and so can a web page that you open in a browser on that network. Use one of these settings:

- `tokenhttp`: a secret of your choosing that every request must carry. Add `&token=YOUR_TOKEN` to the end of the URL, for example `http://hostname:port/motion?Camera%20Name&token=YOUR_TOKEN`, or send the header `Authorization: Bearer YOUR_TOKEN`. Requests without the right token get `401`. Pick a long random value; with an HTTP URL, the token is not encrypted on your network.
- `localhttp`: listen only on this computer, for helper plugins that run on the same Homebridge host. Requests must be addressed to `localhost`, `127.0.0.1` or `[::1]`.

### Config Example

```json
{
  "platform": "Camera-ffmpeg",
  "porthttp": "8080",
  "tokenhttp": "change-me-to-a-long-random-value",
  "topic": "homebridge",
  "cameras": [
    {
      "name": "Camera Name",
      "motion": true,
      "motionTimeout": 1,
      "videoConfig": {
        "source": "-re -i http://10.0.0.1",
        "stillImageSource": "-i http://10.0.0.1",
        "maxStreams": 5,
        "maxWidth": 1280,
        "maxHeight": 720,
        "maxFPS": 15,
        "maxBitrate": 1000
      }
    }
  ]
}
```