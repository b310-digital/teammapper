# Makes the application the root component of a Syft image SBOM.
# Syft describes the scanned image as the root component and names no
# supplier and no author, both NTIA minimum elements. The application
# becomes the root, and the image moves into the component list, so the
# SBOM still names it and its digest. The release tag is the version.
#
# Usage:
#   jq --arg repository owner/repo --arg name repo \
#      --arg image ghcr.io/owner/repo --arg digest sha256:... \
#      --argjson supplier '{"name": "...", "url": "https://..."}' \
#      --arg license MIT --arg tag v1.2.3 \
#      -f .github/scripts/sbom/set-root-component.jq sbom.cdx.json

($supplier | {name, url: [.url]}) as $supplier
| (.metadata.component["bom-ref"] // ($image + "@" + $digest)) as $image_ref
| {
    type: "container",
    "bom-ref": $image_ref,
    name: $image,
    version: $digest,
    purl: ("pkg:oci/" + ($image | split("/") | last) + "@" + ($digest | @uri) + "?repository_url=" + $image)
  } as $image_component
| {
    type: "application",
    "bom-ref": $name,
    supplier: $supplier,
    name: $name,
    version: $tag,
    licenses: [{license: {id: $license}}],
    purl: ("pkg:github/" + $repository + "@" + $tag)
  } as $root
| .metadata.component = $root
| .metadata.supplier = $supplier
| .metadata.authors = [{name: $supplier.name}]
# Syft scans the built image.
| .metadata.lifecycles = [{phase: "post-build"}]
| .components = [$image_component] + (.components // [])
| .dependencies = [{ref: $root["bom-ref"], dependsOn: [$image_ref]}] + (.dependencies // [])
