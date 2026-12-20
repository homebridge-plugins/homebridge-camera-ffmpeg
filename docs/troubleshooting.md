---
layout: page
title: Troubleshooting
permalink: /troubleshooting/
---
### The Home app cannot add the camera, or says it is not reachable

Each camera is its own accessory, with its own network port, and the Home app finds it through mDNS (Bonjour).

- Add each camera separately, with the setup code that Homebridge shows in its log for that camera.
- In Docker, run the container with host networking (`network_mode: host`). With a bridge network, as on a QNAP or Synology NAS by default, the Home app cannot find or reach the camera.
- With a firewall, give Homebridge a fixed range of ports in its settings (`"ports": { "start": 52100, "end": 52150 }` at the top level of `config.json`, next to `bridge`), and allow that range.
- If cameras still do not appear, try another mDNS advertiser in the Homebridge settings.

### Live view does not start, or stops at once

The quickest check is the preview on the plugin's settings page: START PREVIEW with What HomeKit gets runs the same FFmpeg command as a live view in the Home app, and says why it fails. See [the settings page](#the-settings-page) for its messages.

Since 4.3.0, when a live view fails, the log shows FFmpeg's first error messages and quotes the last one; turn on `debug` for the camera (Log FFmpeg output for this camera, on the Advanced tab) to see everything FFmpeg says. Common messages:

- `401 Unauthorized`: the user name or password in `source` is wrong. Characters such as `@`, `:` or `#` in the password must be URL-encoded, for example `%40` for `@`.
- `Connection refused` or `Connection timed out`: wrong address or port, or the camera does not allow that many connections at once.
- `Unknown encoder 'libfdk_aac'`: the FFmpeg in use has no AAC-ELD encoder. Use [the FFmpeg that comes with the plugin](#the-log-says-the-ffmpeg-that-comes-with-the-plugin-is-not-installed), or set `acodec` to `libopus`.
- `Unknown input format: 'alsa'`: see [audio from a USB microphone]({{ site.baseurl }}/configuration/#audio-from-a-usb-microphone-or-webcam).

To test a source outside Homebridge, run FFmpeg with it, for example `ffmpeg -rtsp_transport tcp -i rtsp://user:password@camera/stream -t 10 -f null -`.

### The log says the FFmpeg that comes with the plugin is not installed

The plugin comes with its own FFmpeg, from the ffmpeg-for-homebridge package, with the AAC-ELD encoder (libfdk_aac) that live audio uses by default. An install script downloads it when the plugin is installed. npm 12 and later skip install scripts unless they are allowed. Without it, the plugin uses the `ffmpeg` on the PATH, if there is one, and says at start-up:

> The FFmpeg that comes with the plugin (ffmpeg-for-homebridge) is not installed, so the ffmpeg on the PATH is used, which may lack the AAC-ELD encoder (libfdk_aac) that live audio uses by default. An install script downloads it, which npm 12 and later skip unless it is allowed: add "allowScripts": { "ffmpeg-for-homebridge": true } to the package.json in the Homebridge storage folder, then reinstall the plugin.

To install it:

1. Add `"allowScripts": { "ffmpeg-for-homebridge": true }` to the `package.json` in the Homebridge storage folder, the folder that holds `config.json`, beside its `"dependencies"`.
2. Reinstall the plugin.

Since 4.5.0 the plugin declares that script in its own `package.json`. The Homebridge UI allows the scripts a plugin declares when it installs the plugin globally; when it installs plugins into the storage folder, as on most Homebridge servers and in Docker, it names them in a warning instead, and step 1 is still needed, as it is for `hb-service add`, which installs into that folder too. A global install from a terminal takes the permission on the command line instead: `npm install -g --allow-scripts=ffmpeg-for-homebridge @homebridge-plugins/homebridge-camera-ffmpeg`. Reinstalling also helps when the download itself failed. To use another FFmpeg instead, turn on Use a different FFmpeg in Plugin Settings (`videoProcessor`); the line is then not logged.

### Live view works on the iPhone but not on an Apple TV, iPad or Mac, or stays black

- `vcodec: copy` sends the camera's video as it is. HomeKit plays only H.264, so a camera that sends H.265 never plays this way, and some devices refuse the camera's profile, level or frame structure. Use `libx264`, the default (Convert in Homebridge on the Video tab), or a hardware encoder.
- `mapvideo` and `mapaudio` must point at streams that exist in the source.
- A slow computer, such as an older Raspberry Pi, may not encode in time. Lower `maxWidth`, `maxHeight` and `maxFPS`, or use the camera's smaller substream as `source`.

### HomeKit Secure Video does not record

- Recording needs a home hub (an Apple TV or HomePod) and an iCloud+ plan, and must be turned on for the camera in the Home app.
- HomeKit records only when the camera's motion sensor or doorbell is triggered: turn on `motion` or `doorbell`, and a way to trigger it, such as [the camera's own detection through ONVIF]({{ site.baseurl }}/onvif/), or [MQTT, HTTP or FFmpeg motion detection]({{ site.baseurl }}/automation/). The Recording tab of the settings page lists what is missing.
- A camera that an older version of the plugin put on the bridge stays bridged until its cached accessory is removed in the Homebridge settings.

### Snapshots are slow or old

Set `stillImageSource` to the camera's snapshot URL, such as `http://camera/snapshot.jpg`, with the user name and password in it if the camera asks for them. The plugin downloads such an image directly and asks it first, which is faster than taking a frame from the video stream and starts no FFmpeg. A camera linked to ONVIF does this by itself with the picture address it gives there, once a picture came from it. **TEST SNAPSHOT** on the Snapshots tab of the settings page shows where the picture comes from and how long it takes.

When the log says that Still Image Source answers with a web page or an MJPEG video stream, not a JPEG, the URL is not the camera's snapshot: it asks for a sign-in on a page of its own, or sends video. When it says that it answers with a JPEG that is not whole, the picture was cut off or is not a JPEG past its first bytes, whatever the camera labelled it. FFmpeg then fetches it, as before 4.5.0. When it says that Still Image Source gave Node.js no picture, with why in brackets, such as an HTTP status, the address is in FFmpeg's form, such as `-i http://…`, and FFmpeg fetches it as written from then on, as before 4.5.0, until Homebridge restarts. Look in the camera's manual for its snapshot address, often with `snapshot`, `snap` or `picture` in it, or leave `stillImageSource` empty on a camera linked to ONVIF. When the log says the camera's certificate could not be verified, use its `http://` address, if it has one: Node.js checks certificates, so FFmpeg fetches an `https://` address with a certificate the camera made itself. When the log warns that the snapshot address now has a certificate Node.js does not trust where it was trusted before, the camera's certificate changed, or something else answers at its address: snapshots come from the video, and the plugin tries the address again, less often, until Homebridge restarts and takes it as new.

The log warns when a snapshot takes 5 seconds or more, at most once every 5 minutes for each camera; turn on `debug` for the camera to see the time of each.

The Homebridge UI's camera tiles get their snapshots from a feed of the camera's keyframes, or from the prebuffer, once they have asked a couple of times; see [Watching in the Homebridge UI]({{ site.baseurl }}/configuration/#watching-in-the-homebridge-ui). With `debug`, the log says where each snapshot came from.

### The settings page

**"The plugin's helper process is not running, so previews and ONVIF are unavailable. Editing still works."** or **"The settings page's server did not answer. Try again in a moment."** The settings page has a small server of its own, which the Homebridge UI starts. Close the plugin's settings and open them again; if the message stays, restart the Homebridge UI.

#### When the preview fails

The preview says what went wrong and what to try. SHOW FFMPEG OUTPUT shows FFmpeg's last lines, with passwords hidden.

- "The camera rejected the user name or password." Check the user name and password in the camera's address. Characters such as `@`, `:` or `#` in a password must be URL-encoded in an address, and the Camera tab warns about a password that may need it.
- "Could not reach the camera at …": check the address and that the camera is on.
- "The camera does not have a stream at this path." Check the path in the camera's address. A camera added from its model offers the model's other address patterns.
- "The camera refused another connection." It may already have as many viewers as it allows, such as a recorder and the camera's app.
- "The stream could not be understood." or "Connected, but no picture arrived." If the camera's address is RTSP, try `-rtsp_transport tcp` before `-i`: Connect over TCP (recommended) on the Camera tab.
- "This FFmpeg does not have the encoder "…"." Choose another encoder on the Video tab, or another FFmpeg in Plugin Settings.
- "The camera sends H.265, and the video is passed through. HomeKit needs H.264." Choose Convert in Homebridge, or Convert with the graphics chip, on the Video tab.
- "The camera sends …, which this preview cannot show." Camera stream only cannot show this video. Choose What HomeKit gets to see the video as HomeKit gets it.
- "The camera's stream has no sound." Turn sound off for this camera, or turn it on in the camera.
- "FFmpeg was not found at …": check the FFmpeg path in Plugin Settings.
- "This computer cannot convert the video fast enough (…)." The Home app's live view will stutter the same way. Choose a smaller picture or a lower frame rate on the Video tab, pass the video through if the camera sends H.264, or convert with the graphics chip.
- "This browser cannot decode the video fast enough." Choose a smaller picture under Simulate, or open the Homebridge UI over HTTPS to use the browser's hardware decoder.
- "This browser cannot play the preview." Use a current Chrome, Edge, Firefox or Safari.
- "The video could not be decoded." If the camera's video is passed through, let FFmpeg convert it.

A notice that you are seeing a compatibility view is not an error: the browser could not decode the video, so Homebridge makes the pictures. See [the Compatibility view]({{ site.baseurl }}/settings/#the-compatibility-view).

#### When a test button fails

SEND TEST MOTION, RING TEST DOORBELL and SEND TO HOMEKIT reach the running plugin with the saved config:

- "Turn on Events over HTTP in Plugin Settings, save and restart to test from here." The plugin has neither its HTTP server nor an MQTT broker the page can use.
- "Save and restart Homebridge first. The running plugin does not know this camera yet." The camera is new, or was renamed, since Homebridge started.
- "Nothing answered on port … of this computer." If Events over HTTP was saved since Homebridge started, restart Homebridge.
- "The running plugin turned down the saved token." If the token was changed since Homebridge started, restart Homebridge.
- "This event's MQTT trigger is a pattern, so there is no message to send. Turn on Events over HTTP to test from here."
- "Sent to the broker at … on …": the broker took the message. HomeKit shows the event only if the running plugin is connected to the same broker.

PLAY TEST TONE, through FFmpeg output options (Other):

- "FFmpeg did not finish sending the tone. Check the address and port in the speaker output."
- "FFmpeg could not send the tone: …", followed by FFmpeg's own message. The speaker output's options differ by brand.

PLAY TEST TONE, through a camera speaker the plugin talks to itself:

- "Nothing answered at …": nothing took the connection at that address and port. Check the camera's address, that it is on, and the port under Use another address or sign-in.
- "The camera at … did not answer in time.": something took the connection but did not answer as the camera should. Check the port: a TP-Link camera with older firmware takes TP-Link, older firmware (port 8800).
- "The camera refused the user name or password.": the plugin signs in as the stream address does, or with the ONVIF sign-in. Set the speaker's own user name and password under Use another address or sign-in if they differ. Cameras lock an account for a while after several wrong passwords.
- "The camera has no ONVIF audio backchannel, or none in G.711.": the camera does not offer talking back over ONVIF. Choose its brand's type, or Other.
- "The camera did not take talking back this way." or "… on port 8800.": a TP-Link camera takes one of the two TP-Link types, depending on its firmware; try the other.
- "The camera refused two-way audio on this channel, or does not use G.711.": check the channel, that two-way audio is on in the camera's own settings, and that its audio encoding for two-way audio is G.711.
- "The stream address names no camera to talk to.": enter the speaker host under Use another address or sign-in.

#### When talking back fails during a live view

The log says so in one line, with the camera's name and the kind of failure, and the live view goes on without talking back: `unreachable` (nothing answered, or the connection broke), `timeout` (the camera did not answer in time), `auth` (the camera refused the user name or password) or `unsupported` (the camera does not take talking back this way, as for the test tone above). A TP-Link camera that drops the connection is connected again, and the log says so once. Only one viewer talks at a time; a second live view at the same time has no microphone. Turn on Log FFmpeg output for talk-back (`debugReturn`) on the Advanced tab to see each step.

In the standard form, the FFmpeg that takes a viewer's voice, for `returnAudioTarget` or `talkback`, stops when HomeKit sends it no sound for a while: about 20 seconds after it starts when none has come yet, and about 10 seconds after the last sound. That is FFmpeg's own default for RTP described by SDP, the same from FFmpeg 4.4 to 9.1. The log then says "Talking back stopped for this stream; the video goes on", and talking back stays off until the next live view. In HomeKit's newer form there is no such limit: the FFmpeg of a viewer's voice runs until that viewer lets the speaker go.

TEST CONNECTION, for the MQTT broker:

- "Nothing answered at …": check the address and port, and that the broker is running.
- "No computer answers to the name in …": check the address.
- "The broker at … turned down the username or password."
- "TLS failed with …": check that this port takes TLS, or turn TLS off.
- "… hung up before it answered.": if the broker wants TLS, turn on Use TLS.

#### ONVIF

See [troubleshooting on the ONVIF page]({{ site.baseurl }}/onvif/#troubleshooting): no cameras found, sign-in, the camera's clock, and motion or doorbell events that do not arrive.

### Security notes

- FFmpeg receives the camera's address, with its password, on its command line. While FFmpeg runs, other users of the same computer can see it in the process list. Run Homebridge on a computer that only you use, and give the camera a user that can only view video.
- The plugin reads every message on the MQTT topics it watches. Set a maximum message size on your broker, for example `max_packet_size` in Mosquitto.
- Protect the HTTP server with `tokenhttp`, or with `localhttp` if only this computer sends requests. See [HTTP-based Automation]({{ site.baseurl }}/automation/http.html).
