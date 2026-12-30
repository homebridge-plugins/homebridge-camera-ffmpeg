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
- **3 to review**: the camera works, and that many of its settings need a look. Open the camera to see which; see [Settings That Need a Look](#settings-that-need-a-look).

While there are unsaved changes, a banner above the list names them, with **REVIEW** and **DISCARD ALL…**. Closing the page keeps a draft: the next time it opens, it offers the changes again ("You have unsaved changes from 14:32.") with **RESTORE** and **DISCARD**. A problem that keeps SAVE off is listed as "Fix 1 problem before saving: …".

### A Camera's Page

Select a camera to open its page. The row of chips at the top switches between **All Cameras**, each camera, **Add** and, behind the gear, [Plugin Settings](#plugin-settings).

- **REVERT** puts the camera back the way it was when you opened the page.
- **DELETE…** asks first, then removes the camera when you select SAVE. Until then, UNDO in the banner brings it back. Remove the camera from the Home app as well, where it will show as not responding.
- **Config changes** at the bottom of the page shows the keys this visit changed, with **COPY JSON**. The copy includes passwords.

![The settings of a camera, with its preview playing]({{ site.baseurl }}/assets/settings-editor.png)

### Settings That Need a Look

When a camera has settings that do nothing or are likely wrong, a line under its name says so, such as "3 settings here need a look.", and **REVIEW** lists them. Each has a button to its tab, and where the setting can be taken out safely, a button that does it. Like any other change it stays a draft until you select SAVE, and REVERT undoes it. The check reads the settings only, and connects to nothing.

It lists what the plugin warns about in the log when Homebridge starts, such as FFmpeg options without `-i`, or recording with neither the motion sensor nor the doorbell on, and:

- Still pictures set to the video's own address (`stillImageSource` the same as `source`). Without the setting they come from there too, and the plugin can also use the newest picture of a running recording buffer or the picture address the camera gives through ONVIF.
- Limits for size, frame rate and bitrate, or **Always use these limits**, on a camera whose video is passed through: they do nothing.
- **Always use these limits** without a limit.
- Video analysis beside the camera's own motion events, which cost far less.
- A firmware version written in the settings of a camera linked to ONVIF: the Home app keeps showing it after the camera is updated.

### The Preview

**START PREVIEW** opens one connection to the camera for up to 60 seconds. **+60 S** adds a minute, up to five minutes in all, and **STOP** ends it. The preview also stops when the page goes to the background, another preview starts, or the connection to Homebridge is interrupted. Sound starts muted: the speaker button turns it on, and the meter shows its level.

- **What HomeKit gets** runs the same FFmpeg command as a live view in the Home app. **Simulate** picks the size a device asks for: iPhone or iPad · 1920 × 1080, Away from home · 1280 × 720, Small view · 640 × 360, or Apple Watch · 320 × 240.
- For a camera in [Modern](#homekit-camera-type), What HomeKit gets shows the camera's own H.265, main or small, as HomeKit gets it: nothing is converted, so there is no Simulate.
- **Camera stream only** shows the camera's own stream, passed through, with nothing converted. For a camera with a small stream, **Stream** picks the **Main stream** or the **Small stream**. While it shows a stream as it is, the preview measures the stream's bitrate, which [HomeKit camera type](#homekit-camera-type) uses.

Once a preview has started, figures show beside the picture: **Input** and **Input sound** describe what the camera sends, **Output** and **Encoder** what FFmpeg makes of it and how fast, **First picture** how long the first picture took, **Dropped** what was left out to keep up, and **Player** which player plays it, at what frame rate, and how long a picture takes from its arrival to the screen.

A change to the camera's settings while the preview plays shows "Settings changed." with **RESTART PREVIEW**. When the preview fails, it says why and what to try, and **SHOW FFMPEG OUTPUT** shows FFmpeg's last lines, with passwords hidden. [Troubleshooting]({{ site.baseurl }}/troubleshooting/#the-settings-page) lists the messages.

On a phone, **Preview options and test snapshot**, under the picture, opens these choices and TEST SNAPSHOT, so that the camera's settings show right below the preview.

**TEST SNAPSHOT** takes a snapshot as HomeKit would get it, and shows the picture, how long it took, its size, and how it was fetched: directly from the camera, or from the picture address it gives through ONVIF, and how it signed in; by FFmpeg; or as a frame from the video stream.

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

The Homebridge UI serves the page its files for 30 minutes after it last asked for one. When a decoder or the list of camera models does not load on a page that has been open for longer, the notice says so: close the settings and open them again. Closing them keeps your unsaved changes as a draft.

The figures beside the picture are still those of the real encoder, and **Why?** explains the notice. The Compatibility view runs a second FFmpeg on the Homebridge computer while it plays.

#### H.265

HomeKit live view plays H.264 only. A camera that sends H.265 needs **Convert in Homebridge** or **Convert with the graphics chip** on the Video tab; with the video passed through, the camera's page says "HomeKit cannot play this camera's H.265 video as it is." In HomeKit's newer camera form, for iOS 27, the camera's H.265 is passed through instead: see [HomeKit Camera Type](#homekit-camera-type).

In the preview, What HomeKit gets shows the converted H.264, unless the camera is in Modern, which converts nothing. Camera stream only shows the camera's H.265 itself: with the Hardware decoder where the browser has an H.265 decoder, otherwise with the Browser decoder, which decodes H.265 as well as H.264. The Compatibility view plays only when neither decoder loads, or the device is too slow.

### The Tabs

**Camera**

- **Name**: the name the Home app shows. Renaming a camera gives it a new identity in HomeKit, so it has to be added to the Home app again.
- **Stream address**: **Guided** fields (protocol, host, port, path, user name, password, and **Connect over**), **Paste a URL**, or **FFmpeg options**. An address the fields cannot show stays as FFmpeg options, with the reason, and is saved unchanged; **Start over with guided setup** replaces it.
- **This camera also has a smaller stream**: the small stream's address, for video motion analysis. Nothing is written until its path is entered; for a camera linked to ONVIF, **USE THE CAMERA'S SMALL STREAM** fills the address in.
- **Shown in the Home app**: manufacturer, model, serial number and firmware version. Empty fields show what a camera linked to ONVIF reports, which the Home app follows, or else the plugin's defaults; a value typed here stays. **USE THE CAMERA'S DETAILS** empties the fields the camera reports. See [ONVIF]({{ site.baseurl }}/onvif/#the-cameras-details-in-the-home-app).
- The ONVIF panel: **LINK TO ONVIF…**, the camera's profiles, **REFRESH FROM CAMERA** and **UNLINK**. See [ONVIF]({{ site.baseurl }}/onvif/#linking-a-camera).
- **Status**: how the camera has been doing since Homebridge started, as the running plugin tells it: where the Home app's snapshots come from, or since when it has had none; the last motion and the last press of the doorbell; whether the camera's ONVIF events arrive, and how often the connection was lost; and how many recordings gave video or stayed empty. **Needs a look** beside it says that something is wrong. When the video of three or more recordings or live views arrived with parts missing and the stream comes over UDP, **USE TCP** changes the stream address to TCP, which sends lost packets again. The section shows only for a camera the running plugin knows, so not for one that is new or renamed until Homebridge restarts, and it says nothing of recordings in HomeKit's newer camera form, which the home hub makes itself.
- **Set up from**: the camera model the camera was added from, when it was.

**Video**

- **How video reaches HomeKit**: **Pass the camera's video through (lightest)**, for cameras that send H.264; **Convert in Homebridge (works with any camera)**; or **Convert with the graphics chip**, with the encoders the FFmpeg in use has, and **Add the graphics chip to the stream address**.
- **Largest picture**, **Highest frame rate** and **Highest bitrate**, with **Always use these limits** to ignore smaller requests from HomeKit. None of them applies while the camera's video is passed through.
- **Viewers at the same time**, **Turn the picture**, and under **More video options**: encoder options, the video track and the packet size. Passing the video through turns snapshots and recordings only, not live view; the page then offers to convert instead.

**Sound & Microphone** (the Sound tab)

- **Send the camera's sound to HomeKit**, with **TEST SOUND**, which starts the preview to show whether the stream has sound. **Sound format** is AAC-ELD or Opus; choose Opus with an FFmpeg that has no AAC-ELD encoder.
- **Talk back through the camera's speaker** (Experimental), with the **Camera speaker** it talks through:
  - **ONVIF camera**, **TP-Link**, **TP-Link, older firmware (port 8800)** and **Hikvision**: the plugin talks to the camera's speaker itself. A line says where it talks and whose sign-in it uses, the stream address's or the ONVIF link's, without showing the password. **Use another address or sign-in** takes the speaker's own host, port, user name and password, for a stream that comes through a recorder or a relay, and for Hikvision the two-way audio channel and HTTPS. Turning talking back on picks ONVIF camera for a camera linked to ONVIF.
  - **Other (FFmpeg output)**: the **Speaker output** sends sound from the Home app to the camera as FFmpeg output options. They differ by brand; **Start from a template** offers RTP with G.711 and the Mobotix pager. A speaker output that sends to a TP-Link or Hikvision camera through a script gets a button that switches to the built-in type, keeping only the host and sign-in that differ from the stream address's.
  - **PLAY TEST TONE** plays a voice through the camera speaker, as set on the page: "Mic check, 1, 2, 3", and "Testing, testing, 1, 2, 3" the next time.

**Motion & Doorbell**

Turn on the **Motion sensor** or the **Doorbell**, then choose what triggers them: the camera's own detection through [ONVIF]({{ site.baseurl }}/onvif/), an [MQTT message]({{ site.baseurl }}/automation/mqtt.html), an [HTTP request]({{ site.baseurl }}/automation/http.html), with each camera's URLs ready to copy, [switches in the Home app]({{ site.baseurl }}/automation/switch.html), or video analysis in Homebridge. **Clear motion after** sets when motion from MQTT, HTTP and switches ends, and **Also ring the doorbell on motion**, for a camera with the Doorbell on, makes motion alerts show on Apple TV. Beside each trigger, **On** means that it works: one that has neither sensor to turn on says **Needs a sensor**, and one that lacks something else, such as an MQTT broker, **Needs setup**.

![The Motion & Doorbell tab]({{ site.baseurl }}/assets/settings-motion.png)

**Recording** (HomeKit Secure Video)

**Record with HomeKit Secure Video**, with a list of what recording needs and whether each is done. **Start clips a few seconds before the event** keeps reading the camera while recording is on in the Home app. **Record the camera's own video** saves most of the CPU a recording takes, as the plugin then does not convert it; it needs H.264 no larger than 1920x1080 with a keyframe at least every 4 seconds, and clips are converted otherwise, as the log then says. After saving, turn recording on for the camera in the Home app.

At the end of the tab, [HomeKit camera type](#homekit-camera-type) chooses between the standard form and HomeKit's newer camera form, for iOS 27.

**Snapshots**

Where still pictures come from: **A frame from the video stream**, **A picture address on the camera (fastest)**, or a **Custom FFmpeg input**. Under the choices, the tab says where this camera's snapshots come from: its own picture address, which the plugin downloads and signs in to itself; for a camera linked to ONVIF without one, the picture address it gives through ONVIF, or the video when it gives none; a frame of the video; or an FFmpeg input. A custom input that is FFmpeg's form of a picture address, such as `-i http://…`, is downloaded by the plugin first too, and fetched by FFmpeg as written when the camera gives the plugin no picture there. A camera linked to ONVIF without a picture address has a switch, **Use the picture address the camera gives through ONVIF**, on by default; turn it off for a camera whose picture there is wrong (`onvif.ignoreSnapshot`).

**USE THE CAMERA'S ADDRESS** reads the picture address from a camera linked to ONVIF, and writes it without the user name and password: the plugin signs in with the camera's ONVIF ones when the camera asks. **TEST SNAPSHOT** takes the picture as the plugin does, on the Homebridge computer, and shows it with how long it took, its size and how it came: downloaded directly, signed in with Digest or Basic, from the address the camera gives through ONVIF, by FFmpeg, or from the video, and why when the camera's own address was not used. Events sent over HTTP can carry their own picture, which is shown for 30 seconds.

**Advanced**

**Log FFmpeg output for this camera**, and for talk-back; the **FFmpeg options** that the other tabs make, which can be edited here and show there; and **Other settings kept as they are**, the keys the page does not show, saved unchanged.

### HomeKit Camera Type

HomeKit camera type shows only when the running plugin has said that its Homebridge has HomeKit's newer camera form: Homebridge 2.6 or later, with HAP-NodeJS 2.4, restarted since the plugin was updated. Each camera is **Standard**, which works with every Apple device and is the default, or **Modern (HomeKit Secure Video 3)**, for iOS 27. See [HomeKit's Newer Camera Form]({{ site.baseurl }}/configuration/#homekits-newer-camera-form-ios-27) for what the form does.

A camera whose streams the preview found to be H.264 alone is not offered Modern: "HomeKit's iOS 27 camera form needs H.265. This camera sends H.264, and converting it would load this computer, so it stays Standard." The plugin converts no video for this form.

Modern lists what it needs, each **Done**, **Missing**, or **Not checked** where Homebridge cannot see it:

- **Homebridge with HAP-NodeJS 2.4.0 or later**, with the version running.
- **Node.js 22.20 or later**, with the version running.
- **The camera sends H.265**, with a row for the main stream and one for the small stream, each with **CHECK**, which shows that stream in the preview as it is. A stream gives HomeKit a tier once the preview has found its size, its frame rate and its bitrate. Before a preview: "Start a preview to check."
- **Opus audio**: Modern sends the camera's sound as Opus, whatever the Sound format is, so the FFmpeg in use needs `libopus`.
- **Every Apple device and home hub is on iOS 27, tvOS 27 or later**: "Homebridge cannot see this. Check it yourself."
- **A motion sensor or doorbell is set up**: Modern starts its recordings at their events.
- **Live view and recordings need no video filter**, only for a camera with `videoFilter` other than `none`, always **Missing**: Modern passes the camera's video through as it is, so the filters apply to snapshots only, and what they crop, mask or turn is seen as the camera sends it in live view and in recordings. Filters that need the graphics chip apply nowhere, as snapshots leave them out too. Filters that need the GPU, which snapshots leave out too, do not count.

Choosing Modern asks first, "Switch Front Door to Modern?":

- The Home app hides this camera's recordings while it is Modern. They come back when you switch it back to Standard.
- Every Apple device and home hub in your home must be on iOS 27, tvOS 27 or later. Devices on older versions cannot use this camera.
- For a camera with `videoFilter` other than `none`: the video filters, named, apply to snapshots only, or nowhere when they need the graphics chip: live view and recordings show the camera's video as it sends it, with nothing cropped or masked.
- The camera stays paired, and keeps its room and automations.

**SWITCH TO MODERN** writes `homekitForm` and the tiers: each H.265 stream with the size, frame rate and bitrate the preview found, as it found them, the best one for live view and recording and the other for live view. It stays off until a stream gives a tier. Going back to Standard asks the same way for a camera saved as Modern, and keeps its tiers; for one that was Standard when you opened the page, it puts the camera back as it was.

For a camera in Modern, **What HomeKit gets** lists its tiers, and says:

- why the camera would stay Standard, such as no tier or no motion sensor or doorbell;
- when a tier states more than Apple's highest bitrate for its size, with the advice to lower the camera's bitrate for that stream: 5000 kbit/s for 4K, 3000 for 2K, 1800 for 1080p, 800 for 720p and 190 for 640 × 360;
- when the lowest tier states more than 225 kbit/s, the most an Apple Watch away from home plays;
- that the camera has a speaker in HomeKit only with talking back set up on the Sound tab, and that a speaker output gets the voice at 48 kHz, so it needs its own `-ar`.

A preview never changes the tiers. When the streams checked differ from them, **USE THE CHECKED STREAMS** writes them again, keeping `keepRunning` and a `peakBitrate` still at least the bitrate; a stream not checked keeps its tier. A bitrate within a fifth of the one written is not a difference, as the measured one moves with the picture, unless it settles a warning above. The camera's title shows **Modern**, and the Video tab says that its settings apply only if the camera stays Standard. The choice takes effect after you save and restart Homebridge.

### Test Actions

- **TEST SNAPSHOT**, beside the preview and on the Snapshots tab: takes a snapshot with the settings on the page, saved or not.
- **TEST SOUND**, on the Sound tab: starts the preview and shows the sound level.
- **PLAY TEST TONE**, on the Sound tab: plays a voice through the camera speaker or the speaker output, saved or not. It says "Mic check, 1, 2, 3" and "Testing, testing, 1, 2, 3" in turn, so that you can tell a second press from the first.
- **SEND TEST MOTION** and **RING TEST DOORBELL**, on the Motion & Doorbell tab: send the event to the running plugin, through its HTTP server on this computer or its MQTT broker.
- **TEST CONNECTION**, under MQTT in Plugin Settings: connects to the broker once with the settings on the page, saved or not.

SEND TEST MOTION and RING TEST DOORBELL test the running plugin, so they use the saved config: turn on **Events over HTTP** or set an MQTT broker in Plugin Settings, save, and restart Homebridge first. A camera added since Homebridge started needs the same.

### Plugin Settings

The gear in the row of chips, or **PLUGIN SETTINGS** beside ADD CAMERA above the list, opens the settings of the plugin as a whole. A setting that is cleared leaves the config.

- **Events over HTTP**: lets other devices trigger motion and the doorbell over HTTP, on the **Port** you set. **Only from this computer** accepts requests from this computer only. A **Token**, made with **GENERATE**, has to come with every request. Without either, the page warns that anyone on your network can trigger motion and the doorbell.
- **MQTT**: the **Broker address**, **Port**, **Use TLS**, **Username** and **Password**, with **TEST CONNECTION**. Each camera's topics are on its Motion & Doorbell tab.
- **FFmpeg**: the plugin comes with its own FFmpeg. **Use a different FFmpeg** takes the path to another one, such as a build with your graphics chip's encoder, and the page shows its version and which encoders it has: AAC-ELD and Opus for sound, the graphics chips for H.264, and the H.265 encoders, a graphics chip's or libx265 in software, or that it has none. The plugin converts no video to H.265: HomeKit's newer camera form, for iOS 27, takes the camera's own H.265 only.
- **Bridge**: whether the plugin runs on its own child bridge or on the main bridge. Change this on the Plugins page of the Homebridge UI: **Child Bridge Config** in the plugin's menu, or **Set Up Child Bridge** for a plugin on the main bridge.
- **More**: the plugin's **Name** in the Homebridge log.
- **Help**: the version installed, the classic form, and Share a Working Configuration.

#### Share a Working Configuration

When a camera works, share its settings so that others with the same model set theirs up quicker. Under Help, choose the camera, enter its **Brand and model**, **How you run it** and any **Notes**. The page writes the camera's settings as a page for the [tested configurations]({{ site.baseurl }}/configs/), with USERNAME, PASSWORD and CAMERA-IP in place of yours, and lists what it left out and why. Read the text, copy it, and post it yourself. The plugin sends nothing.

#### The Classic Form

**OPEN THE CLASSIC FORM** under Help shows the form the Homebridge UI makes from the plugin's config schema, below the page. The page follows what you change there. While it is open, the form fills in defaults and drops the settings it does not know, so close it with **CLOSE THE CLASSIC FORM** before you select SAVE: the page then puts those settings back, leaves out the defaults, and keeps only your own changes. A config saved with the form still open is saved the way the form has it. Its **HomeKit Camera Type (iOS 27)** section, closed until opened, has `homekitForm` and the tiers, for writing them by hand.
