#!/usr/bin/env bash
# NSIS displays these BMPs at native size (164x314 sidebar, 150x57 right header).
# Supersample at 6x from official logo-free Albion painting crops + crisp Endurance
# emblem, then downsample once into 24-bit uncompressed BGR24 BMP3 with zero banding,
# zero neon halos, and zero flat-black box seams on Windows MUI2 wizard pages.
set -euo pipefail
cd "$(dirname "$0")/.."
icons=src-tauri/icons
art=public/assets/banners/banner-19.jpg

# 1. Sidebar (164x314 -> 984x1884 at 6x): crisp logo-free Avalon landscape crop
#    (strictly top y=0..1120 above the watermark) + light cinematic slate veil + crisp emblem.
magick \
  \( "$art" -crop 2720x1120+0+0 +repage -filter Lanczos -resize 3200x1884^ -gravity North -extent 984x1884 \) \
  \( -size 984x1884 gradient:'#0D162658-#0B132294' \) -compose over -composite \
  \( -size 984x1884 xc:none -fill '#060C1855' -draw "circle 492,916 492,650" -blur 0x26 \) -compose over -composite \
  -fill '#0D1524' -stroke '#E2F2FFB8' -strokewidth 6 \
  -draw "circle 492,906 492,650" \
  \( "$icons/icon.png" -filter Lanczos -resize 496x496 \
     \( -size 496x496 xc:black -fill white -stroke none -draw "circle 248,248 248,0" \) \
     -alpha off -compose copyopacity -composite \) \
  -gravity northwest -geometry +244+658 -compose over -composite +repage \
  -filter Lanczos -resize 164x314! -dither FloydSteinberg -alpha off \
  -type TrueColor -depth 8 -compress none "BMP3:$icons/nsis-sidebar.bmp"

# 2. Header (150x57 -> 900x342 at 6x): MUI_HEADERIMAGE_RIGHT sits on NSIS's #FFFFFF
#    header bar, so start seamlessly at pure #FFFFFF on the left and feather softly
#    into an airy sky-blue Avalon cloud crop on the right behind the crisp emblem.
magick \
  -size 900x342 xc:'#FFFFFF' \
  \( "$art" -crop 2400x920+160+0 +repage -filter Lanczos -resize 900x342^ -gravity center -extent 900x342 \
     \( -size 900x342 xc:'#F8FAFC' \) -compose screen -define compose:args=35 -composite \
     \( -size 342x900 gradient:'#000000-#FFFFFF' -rotate -90 -sigmoidal-contrast 4,58% \) \
     -alpha off -compose copyopacity -composite \) \
  -compose over -composite \
  \( -size 900x342 xc:none -fill '#0F172A2E' -draw "circle 726,176 726,44" -blur 0x14 \) -compose over -composite \
  -fill '#0F172A' -stroke '#64748B90' -strokewidth 5 \
  -draw "circle 726,171 726,44" \
  \( "$icons/icon.png" -filter Lanczos -resize 244x244 \
     \( -size 244x244 xc:black -fill white -stroke none -draw "circle 122,122 122,0" \) \
     -alpha off -compose copyopacity -composite \) \
  -gravity northwest -geometry +604+49 -compose over -composite +repage \
  -filter Lanczos -resize 150x57! -dither FloydSteinberg -alpha off \
  -type TrueColor -depth 8 -compress none "BMP3:$icons/nsis-header.bmp"
