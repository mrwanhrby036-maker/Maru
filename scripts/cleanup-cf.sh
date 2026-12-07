#!/usr/bin/env bash
cd /home/user/ابو-راضي
cp index.html index.html.bak
cp admin.html admin.html.bak
for f in index.html admin.html; do
  sed -i 's/if (!window\.__cfRLUnblockHandlers) return false; //g' "$f"
  sed -i 's/ data-cf-modified-[A-Za-z0-9_-]*=""//g' "$f"
  sed -i 's/type="32a88c6ca92437f63ab31c54-module"/type="module"/g' "$f"
  sed -i 's/type="32a88c6ca92437f63ab31c54-text\/javascript"/type="text\/javascript"/g' "$f"
  sed -i 's/type="d58dd498c26dd5fd4f0a440d-text\/javascript"/type="text\/javascript"/g' "$f"
  sed -i 's|<script src="/cdn-cgi/scripts/7d0fa10a/cloudflare-static/rocket-loader\.min\.js"[^>]*></script>||g' "$f"
done
echo "=== remaining cfRL/data-cf/rocket refs ==="
grep -n "__cfRL\|data-cf-modified\|rocket-loader\|cdn-cgi" index.html admin.html || echo "(none)"
echo "=== script tags now ==="
grep -n "<script" index.html admin.html
