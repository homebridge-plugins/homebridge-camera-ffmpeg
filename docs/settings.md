---
layout: page
title: Settings Page
permalink: /settings/
---
The plugin's settings page opens from **Plugins** in the Homebridge UI. It lists your cameras, lets you add and change them, and plays a preview of what HomeKit gets before you save.

The page reads the config without connecting to any camera. It writes only the keys you change: a control left at its default writes no key, and a value put back gives the key back as it was. Nothing is saved until you select **SAVE**, the Homebridge UI's own button at the bottom of the page. Restart Homebridge, or the plugin's child bridge, afterwards.

The page is in Traditional Chinese when the Homebridge UI is set to 繁體中文, and in English for every other language.

### The Camera List

Each row shows a camera's name, where its stream comes from, and its state:

- **Edited** or **New**: changed or added since you opened the page.
- **Needs attention**: something keeps the plugin from using the camera, such as a missing stream address or a name used twice. The camera is left out of HomeKit until that is put right.
- **On the bridge**: an older version of the plugin put the camera on the Homebridge bridge, and it works from there as before. To make it an accessory of its own, remove its cached accessory in the Homebridge UI and add the camera to the Home app again. The Home app then treats it as a new camera, so its room, automations and recordings start over.

While there are unsaved changes, a banner above the list names them, with **REVIEW** and **DISCARD ALL…**. Closing the page keeps a draft: the next time it opens, it offers the changes again ("You have unsaved changes from 14:32.") with **RESTORE** and **DISCARD**. A problem that keeps SAVE off is listed as "Fix 1 problem before saving: …".

### A Camera's Page

Select a camera to open its page. The row of chips at the top switches between **All Cameras**, each camera, **Add** and, behind the gear, [Plugin Settings](#plugin-settings).

- **REVERT** puts the camera back the way it was when you opened the page.
- **DELETE…** asks first, then removes the camera when you select SAVE. Until then, UNDO in the banner brings it back. Remove the camera from the Home app as well, where it will show as not responding.
- **Config changes** at the bottom of the page shows the keys this visit changed, with **COPY JSON**. The copy includes passwords.

![The settings of a camera, with its preview playing]({{ site.baseurl }}/assets/settings-editor.png)

### The Preview

**START PREVIEW** opens one connection to the camera for up to 60 seconds. **+60 S** adds a minute, up to five minutes in all, and **STOP** ends it. The preview also stops when the page goes to the background or another preview starts. Sound starts muted: the speaker button turns it on, and the meter shows its level.

- **What HomeKit gets** runs the same FFmpeg command as a live view in the Home app. **Simulate** picks the size a device asks for: iPhone or iPad · 1920 × 1080, Away from home · 1280 × 720, Small view · 640 × 360, or Apple Watch · 320 × 240.
- **Camera stream only** shows the camera's own stream, passed through, with nothing converted.

Beside the picture, **Input** and **Input sound** describe what the camera sends, **Output** and **Encoder** what FFmpeg makes of it and how fast, **First picture** how long the first picture took, **Dropped** what was left out to keep up, and **Player** which player plays it, at what frame rate, and how long a picture takes from its arrival to the screen.

A change to the camera's settings while the preview plays shows "Settings changed." with **RESTART PREVIEW**. When the preview fails, it says why and what to try, and **SHOW FFMPEG OUTPUT** shows FFmpeg's last lines, with passwords hidden. [Troubleshooting]({{ site.baseurl }}/troubleshooting/#the-settings-page) lists the messages.

**TEST SNAPSHOT** takes a snapshot as HomeKit would get it, and shows the picture, how long it took, its size, and how it was fetched: directly from the camera, by FFmpeg, or as a frame from the video stream.

#### Which Player Plays the Preview

The preview plays in the browser, with the first of these players that works there. Its name shows on the picture and in the Player row.

1. **Hardware decoder**: the browser's own video decoder. Browsers lend it to a page only over HTTPS, or when the Homebridge UI is opened at `localhost` on the Homebridge computer itself.
2. **Built-in player**: the browser's own video player. It needs the Homebridge UI to let a page play media from `blob:` addresses (`media-src blob:` in its content security policy). Homebridge UI 5.30.2 does not, so there this player is not used. The page checks again each time it opens, so the player starts working, with no new release of the plugin, once the Homebridge UI allows it.
3. **Browser decoder**: a decoder that runs in the page, in WebAssembly. Over plain HTTP, the usual way to open the Homebridge UI, this is the player. The browser fetches it, a few megabytes, only when a preview starts.

When the browser cannot decode every picture in time, the preview first shows keyframes only, then moves to the Compatibility view.

#### The Compatibility View

When no player can play the camera's video, Homebridge makes the pictures instead: about ten a second, 640 pixels wide, with the sound beside them. A notice above the picture says why:

- "The browser decoder could not be loaded, so you are seeing a compatibility view (10 pictures a second)."
- "No decoder for the camera's H.265 video could be loaded, so you are seeing a compatibility view (10 pictures a second)."
- "This device cannot decode the video fast enough, so you are seeing a compatibility view (10 pictures a second)."

The figures beside the picture are still those of the real encoder, and **Why?** explains the notice. The Compatibility view runs a second FFmpeg on the Homebridge computer while it plays.

#### H.265

HomeKit live view plays H.264 only. A camera that sends H.265 needs **Convert in Homebridge** or **Convert with the graphics chip** on the Video tab; with the video passed through, the camera's page says "HomeKit cannot play this camera's H.265 video as it is."

In the preview, What HomeKit gets shows the converted H.264. Camera stream only shows the camera's H.265 itself: with the Hardware decoder where the browser has an H.265 decoder, otherwise with the Browser decoder, which decodes H.265 as well as H.264. The Compatibility view plays only when neither decoder loads, or the device is too slow.

### The Tabs

**Camera**

- **Name**: the name the Home app shows. Renaming a camera gives it a new identity in HomeKit, so it has to be added to the Home app again.
- **Stream address**: **Guided** fields (protocol, host, port, path, user name, password, and **Connect over**), **Paste a URL**, or **FFmpeg options**. An address the fields cannot show stays as FFmpeg options, with the reason, and is saved unchanged; **Start over with guided setup** replaces it.
- **This camera also has a smaller stream**: the small stream's address, for video motion analysis.
- **Shown in the Home app**: manufacturer, model, serial number and firmware version. **FILL FROM CAMERA** reads them from a camera linked to ONVIF.
- The ONVIF panel: **LINK TO ONVIF…**, the camera's profiles, **REFRESH FROM CAMERA** and **UNLINK**. See [ONVIF]({{ site.baseurl }}/onvif/#linking-a-camera).
- **Set up from**: the camera model the camera was added from, when it was.

**Video**

- **How video reaches HomeKit**: **Pass the camera's video through (lightest)**, for cameras that send H.264; **Convert in Homebridge (works with any camera)**; or **Convert with the graphics chip**, with the encoders the FFmpeg in use has, and **Add the graphics chip to the stream address**.
- **Largest picture**, **Highest frame rate** and **Highest bitrate**, with **Always use these limits** to ignore smaller requests from HomeKit.
- **Viewers at the same time**, **Turn the picture**, and under **More video options**: encoder options, the video track and the packet size.

**Sound & Microphone** (the Sound tab)

- **Send the camera's sound to HomeKit**, with **TEST SOUND**, which starts the preview to show whether the stream has sound. **Sound format** is AAC-ELD or Opus; choose Opus with an FFmpeg that has no AAC-ELD encoder.
- **Talk back through the camera's speaker** (Experimental), with the **Camera speaker** it talks through:
  - **ONVIF camera**, **TP-Link**, **TP-Link, older firmware (port 8800)** and **Hikvision**: the plugin talks to the camera's speaker itself. A line says where it talks and whose sign-in it uses, the stream address's or the ONVIF link's, without showing the password. **Use another address or sign-in** takes the speaker's own host, port, user name and password, for a stream that comes through a recorder or a relay, and for Hikvision the two-way audio channel and HTTPS. Turning talking back on picks ONVIF camera for a camera linked to ONVIF.
  - **Other (FFmpeg output)**: the **Speaker output** sends sound from the Home app to the camera as FFmpeg output options. They differ by brand; **Start from a template** offers RTP with G.711 and the Mobotix pager. A speaker output that sends to a TP-Link or Hikvision camera through a script gets a button that switches to the built-in type, keeping only the host and sign-in that differ from the stream address's.
  - **PLAY TEST TONE** plays a 2-second beep through the camera speaker, as set on the page.

**Motion & Doorbell**

Turn on the **Motion sensor** or the **Doorbell**, then choose what triggers them: the camera's own detection through [ONVIF]({{ site.baseurl }}/onvif/), an [MQTT message]({{ site.baseurl }}/automation/mqtt.html), an [HTTP request]({{ site.baseurl }}/automation/http.html), with each camera's URLs ready to copy, [switches in the Home app]({{ site.baseurl }}/automation/switch.html), or video analysis in Homebridge. **Clear motion after** sets when motion from MQTT, HTTP and switches ends, and **Also ring the doorbell on motion** makes motion alerts show on Apple TV.

![The Motion & Doorbell tab]({{ site.baseurl }}/assets/settings-motion.png)

**Recording** (HomeKit Secure Video)

**Record with HomeKit Secure Video**, with a list of what recording needs and whether each is done. **Start clips a few seconds before the event** keeps reading the camera while recording is on in the Home app. After saving, turn recording on for the camera in the Home app.

**Snapshots**

Where still pictures come from: **A frame from the video stream**, **A picture address on the camera (fastest)**, or a **Custom FFmpeg input**. **USE THE CAMERA'S ADDRESS** reads the picture address from a camera linked to ONVIF. Events sent over HTTP can carry their own picture, which is shown for 30 seconds.

**Advanced**

**Log FFmpeg output for this camera**, and for talk-back; the **FFmpeg options** that the other tabs make, which can be edited here and show there; and **Other settings kept as they are**, the keys the page does not show, saved unchanged.

### Test Actions

- **TEST SNAPSHOT**, beside the preview and on the Snapshots tab: takes a snapshot with the settings on the page, saved or not.
- **TEST SOUND**, on the Sound tab: starts the preview and shows the sound level.
- **PLAY TEST TONE**, on the Sound tab: plays a 2-second beep through the camera speaker or the speaker output, saved or not.
- **SEND TEST MOTION** and **RING TEST DOORBELL**, on the Motion & Doorbell tab: send the event to the running plugin, through its HTTP server on this computer or its MQTT broker.
- **SEND TO HOMEKIT**, in Choose Events…: sends the chosen trigger's event to the running plugin in the same way.
- **TEST CONNECTION**, under MQTT in Plugin Settings: connects to the broker once with the settings on the page, saved or not.

SEND TEST MOTION, RING TEST DOORBELL and SEND TO HOMEKIT test the running plugin, so they use the saved config: turn on **Events over HTTP** or set an MQTT broker in Plugin Settings, save, and restart Homebridge first. A camera added since Homebridge started needs the same.

### Plugin Settings

The gear in the row of chips, or **PLUGIN SETTINGS** beside ADD CAMERA above the list, opens the settings of the plugin as a whole. A setting that is cleared leaves the config.

- **Events over HTTP**: lets other devices trigger motion and the doorbell over HTTP, on the **Port** you set. **Only from this computer** accepts requests from this computer only. A **Token**, made with **GENERATE**, has to come with every request. Without either, the page warns that anyone on your network can trigger motion and the doorbell.
- **MQTT**: the **Broker address**, **Port**, **Use TLS**, **Username** and **Password**, with **TEST CONNECTION**. Each camera's topics are on its Motion & Doorbell tab.
- **FFmpeg**: the plugin comes with its own FFmpeg. **Use a different FFmpeg** takes the path to another one, such as a build with your graphics chip's encoder, and the page shows its version and which encoders it has: AAC-ELD and Opus for sound, the graphics chips for H.264, and the H.265 encoders, a graphics chip's or libx265 in software, or that it has none. The plugin converts no video to H.265: HomeKit's newer camera form, for iOS 27, takes the camera's own H.265 only.
- **Bridge**: whether the plugin runs on its own child bridge or on the main bridge. Change this under Bridge Settings in the Homebridge UI.
- **More**: the plugin's **Name** in the Homebridge log.
- **Help**: the version installed, the classic form, and Share a Working Configuration.

#### Share a Working Configuration

When a camera works, share its settings so that others with the same model set theirs up quicker. Under Help, choose the camera, enter its **Brand and model**, **How you run it** and any **Notes**. The page writes the camera's settings as a page for the [tested configurations]({{ site.baseurl }}/configs/), with USERNAME, PASSWORD and CAMERA-IP in place of yours, and lists what it left out and why. Read the text, copy it, and post it yourself. The plugin sends nothing.

#### The Classic Form

**OPEN THE CLASSIC FORM** under Help shows the form the Homebridge UI makes from the plugin's config schema, below the page. The page follows what you change there.
