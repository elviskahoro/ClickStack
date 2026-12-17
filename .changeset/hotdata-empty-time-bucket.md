---
'@hyperdx/common-utils': patch
---

fix: type an empty Hotdata `__hdx_time_bucket` column as DateTime so charts
over a window with no rows render instead of throwing "No timestamp column
found".
