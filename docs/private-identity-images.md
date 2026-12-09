# Private profile pictures and club logos

The workspace fetches each image through an authenticated, non-cacheable endpoint. Profile pictures are self-only and unavailable to the Platform Owner or impersonating sessions. Logo visibility follows school and club access. Club logo changes use the existing active representative and academic-year checks.

Uploads accept JPEG and PNG up to 2 MiB, 4096 pixels per side and 12 megapixels. ClubOS rejects animated images, applies the selected square crop, and writes a metadata-free 384 × 384 PNG. The upload and the image that will be served both require a clean verdict from the configured attachment scanner. An unavailable scanner prevents saving.

The existing private storage provider holds the normalized image. Replacement and removal immediately retire the previous object. Account deactivation retires the profile picture as part of the same transaction. The existing maintenance command deletes retired images and recovers staged uploads that have been unfinished for at least one hour. Private backups include the active image objects and their integrity hashes.

Existing backup retention applies to backups containing images. A separate retention schedule for photos in backups remains part of the pending account-erasure policy. Club logos stay with the original club record unless a separate rollover policy is approved. Existing rollover behavior still carries the icon and colour into the new record.

Browser regressions use synthetic images and an isolated scanner fixture. The normal application always uses the configured scanner.
