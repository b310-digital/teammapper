# Removes email addresses from every string of a CycloneDX SBOM and keeps the
# rest of the text. "Jane Doe <jane@example.com>" becomes "Jane Doe", and
# every email key goes, as in a supplier contact.
#
# The identifier keys stay as they are: they hold links and package IDs that
# the email pattern matches too, such as git+ssh://git@github.com/owner/repo.git
# or pkg:npm/foo@1.0.0-alpha.beta. jq exits with an error when any other
# string still holds an address.
#
# .github/workflows/sbom.yml runs it on the release SBOM. A frontend image
# build runs it on the file that `pnpm sbom` writes, because pnpm copies each
# package.json author with its email address into authors[].name.
#
# Usage: jq -f .github/scripts/sbom/strip-emails.jq sbom.cdx.json

def email: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}";
def identifiers: ["url", "purl", "bom-ref", "ref", "dependsOn"];

walk(if type == "object" then
  del(.email)
  | with_entries(
      if (.value | type) == "string" and (.key | IN(identifiers[]) | not) and (.value | test(email)) then
        .value |= (gsub("\\s*[<(]?" + email + "[>)]?"; "") | gsub("^[\\s,]+|[\\s,]+$"; ""))
        | select(.value != "")
      else . end)
else . end)
| if [paths(type == "string") as $path
      | select($path | map(select(type == "string")) | last | IN(identifiers[]) | not)
      | getpath($path) | select(test(email))] != []
  then error("the SBOM still holds email addresses outside its identifier keys")
  else . end
