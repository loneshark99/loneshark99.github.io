---
layout: default
title: Series
nav_order: 4
permalink: /series/
has_children: true
search_exclude: true
---

# Tutorial Series

Daily, day-by-day tutorial series, plus flagship debugging guides. Pick a topic and work through it in order — each series page lists every part, published and planned.

{% for entry in site.data.series %}
{% assign slug = entry[0] %}
{% assign info = entry[1] %}
{% assign published = site.posts | where: "series", slug | sort: "series_day" %}
## [{{ info.title }}]({{ '/series/' | append: slug | append: '/' | relative_url }})

{{ info.tagline }}

**{{ published.size }} of {{ info.total_days }} {{ info.unit_plural | default: "days" }} published.**
{% if published.size > 0 %}Latest: [{{ published.last.title | escape }}]({{ published.last.url | relative_url }}) ({{ published.last.date | date: "%b %d, %Y" }}).{% endif %}
{% endfor %}
