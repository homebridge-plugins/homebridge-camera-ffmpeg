---
layout: page
title: Tested Configurations
permalink: /configs/
---
Users have shared configurations that work with their cameras. Look here for your model, or share one that works for you.

### In the Settings Page

You rarely need to copy a configuration from here by hand. The plugin's settings page has a search under **Find your camera's model**, built from these pages: each one whose stream address the page can read becomes a template, with the camera's own address, user name, password and channel left as fields for yours. A template is marked **Shared by a user**, with the year it was shared. **Brand pattern** marks the address most of a brand's cameras use, for a model that is not in the list. When the preview fails, the page offers the model's other address patterns, if it has any.

A camera added from a template keeps the model in its `template` key, which the Camera tab shows as "Set up from". Settings that a shared configuration used but the plugin no longer needs are left out, and the page says which.

A page added here reaches the search with a later release of the plugin.

### Share Yours

When a camera works, open the plugin's settings, then **Plugin Settings**, **Help** and **Share a Working Configuration**. Choose the camera, enter its brand and model, how you run it and any notes. The page writes the camera's settings as a page for this list, with USERNAME, PASSWORD and CAMERA-IP in place of yours, and lists anything it left out and why. Read it, copy it, and post it as a [Tested Configuration issue](https://github.com/homebridge-plugins/homebridge-camera-ffmpeg/issues/new?assignees=&labels=tested+config&template=tested_config.md); it will be added to this list.

The plugin sends nothing by itself. Before you post, check that the text holds no password, address or serial number of yours: the page warns when it finds one of the camera's in what you typed.

### Finding Your Camera's Addresses

iSpyConnect [maintains a large database](https://www.ispyconnect.com/sources.aspx) of camera manufacturers, supported methods (MJPEG, FFMPEG, RTSP), and the necessary URLs for accessing video, audio, and stills. If you don’t know that information, iSpyConnect is a great place to start. A camera that answers ONVIF gives its addresses itself: see [ONVIF]({{ site.baseurl }}/onvif/).

Talking back through an ONVIF, TP-Link or Hikvision camera needs no FFmpeg output options or script any more: see [Talking Back Through the Camera]({{ site.baseurl }}/configuration/#talking-back-through-the-camera). Share a Working Configuration leaves `talkback` and `returnAudioTarget` out, as they hold the camera's own address.

Keep in mind that many configs on this site were written for older versions of the plugin, and may require tweaks for the current version. Also, while many of these configs use the `-re` setting in the source, the FFmpeg developers recommend against using that for live sources, so I'd suggest first trying without that set. If you have any updates for any of these configs, please open an issue on the GitHub page.

### The List

Users have submitted {{ site.configs | size }} configurations:

{% assign collection = site.configs | sort_natural:"title" %}

{% for config in collection %}
+ [{{ config.title }}]({{ site.baseurl }}{{ config.url }}){% if config.comment %}
*{{ config.comment }}*{% endif %}{% endfor %}
