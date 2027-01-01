/** A file of a dictionary, pinned by its hash. */
type DictionaryFile = { url: string; sha256: string }

/** A language whose spelling can be checked, and where its dictionary is. */
export type Dictionary = {
  /** Its BCP 47 tag, as the vault's settings have it. */
  id: string
  name: string
  licence: string
  /** The page that says who made it, with its licence. */
  source: string
  /** What is downloaded, in megabytes. */
  megabytes: number
  aff: DictionaryFile
  dic: DictionaryFile
}

/**
 * LibreOffice's dictionaries, at one commit. A new version is a new commit with
 * new hashes: a device that has the old one downloads it again.
 */
const REPOSITORY = "LibreOffice/dictionaries"
const COMMIT = "79195b017e6d70151337856c59e7d13d311d6630"

const at = (path: string, sha256: string): DictionaryFile => ({
  url: `https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/${path}`,
  sha256,
})
const page = (path: string) =>
  `https://github.com/${REPOSITORY}/blob/${COMMIT}/${path}`

/** Each was compared with Hunspell itself (ADR-0044) before it was added. */
export const DICTIONARIES: readonly Dictionary[] = [
  {
    id: "en-US",
    name: "English (United States)",
    licence: "BSD-style, from SCOWL",
    source: page("en/README_en_US.txt"),
    megabytes: 0.6,
    aff: at(
      "en/en_US.aff",
      "e746c882dd6f303c2c46e7452804b9201115a6942cfeb15f18f8edf774d2e24e",
    ),
    dic: at(
      "en/en_US.dic",
      "f0b1a234bd178bdd01875b2a392a9647f888b8fe879f79c52aae62c2759b3647",
    ),
  },
  {
    id: "en-GB",
    name: "English (United Kingdom)",
    licence: "LGPL",
    source: page("en/README_en_GB.txt"),
    megabytes: 1.3,
    aff: at(
      "en/en_GB.aff",
      "0fd6ed120ef28957847d98ba5149b117e27116cf81b5aa36208453f6755a36fd",
    ),
    dic: at(
      "en/en_GB.dic",
      "04e90f34f5263bf26780e9c4a442e9ad16584e227af49ddd1b3b21b01df5b29c",
    ),
  },
  {
    id: "fr",
    name: "French",
    licence: "MPL 2.0",
    source: page("fr_FR/dictionaries/README_dict_fr.txt"),
    megabytes: 1.4,
    aff: at(
      "fr_FR/dictionaries/fr.aff",
      "c176610cd5dc4846806a65ddd029f422d87978bf58f224aa44222662a16a2de5",
    ),
    dic: at(
      "fr_FR/dictionaries/fr.dic",
      "b78a868e31dd6e373b6c3217969afb898a9acde828a5e7ef97308da42218c88c",
    ),
  },
  {
    id: "pt-BR",
    name: "Portuguese (Brazil)",
    licence: "LGPL 3 or MPL",
    source: page("pt_BR/README_pt_BR.txt"),
    megabytes: 5.5,
    aff: at(
      "pt_BR/pt_BR.aff",
      "21d8ad2a769a60e17e2b5ea4ef11d4d593a58b9e2a82d642ef82d6a4c5523865",
    ),
    dic: at(
      "pt_BR/pt_BR.dic",
      "a38bfb26b68ece2834e79fe83e48d5792652970ace12db89d1b9674bf9933183",
    ),
  },
  {
    id: "pt-PT",
    name: "Portuguese (Portugal)",
    licence: "GPL 2, LGPL 2.1 or MPL 1.1",
    source: page("pt_PT/README_pt_PT.txt"),
    megabytes: 1.6,
    aff: at(
      "pt_PT/pt_PT.aff",
      "975a209fcc892cb382fa5f34a28c391a39668661ce373ae071287809c5fcae24",
    ),
    dic: at(
      "pt_PT/pt_PT.dic",
      "e29ba2d7aa8a2ad43e9cb46ac6473064b661545c87002aea90e18899d98d3cc9",
    ),
  },
  {
    id: "es-ES",
    name: "Spanish (Spain)",
    licence: "GPL 3, LGPL 3 or MPL 1.1",
    source: page("es/LICENSE.md"),
    megabytes: 0.9,
    aff: at(
      "es/es_ES.aff",
      "e73a9bf8e1383f4986a5dc9e2fbed49371c0c61f511c626d15586bd433c1cad9",
    ),
    dic: at(
      "es/es_ES.dic",
      "6975dddec3d5d2c676069537bc67b4b5f786c65c5d4cf6703a82acf779ac9ec1",
    ),
  },
]
