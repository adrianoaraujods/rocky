/**
 * The names of functions in an `.xlsx`. One that came after the format has a
 * prefix there, without which Excel does not know it (`#NAME?`), and so have
 * the names that `LET` and `LAMBDA` give to values. The editor shows neither.
 */
import { TOKENS } from "./formula.ts"

const NEWER = new Set(
  `
ACOT ACOTH AGGREGATE ARABIC ARRAYTOTEXT BASE BETA.DIST BETA.INV BINOM.DIST
BINOM.DIST.RANGE BINOM.INV BITAND BITLSHIFT BITOR BITRSHIFT BITXOR BYCOL
BYROW CEILING.MATH CEILING.PRECISE CHISQ.DIST CHISQ.DIST.RT CHISQ.INV
CHISQ.INV.RT CHISQ.TEST CHOOSECOLS CHOOSEROWS COMBINA CONCAT CONFIDENCE.NORM
CONFIDENCE.T COT COTH COVARIANCE.P COVARIANCE.S CSC CSCH DAYS DECIMAL
DETECTLANGUAGE DROP ENCODEURL ERF.PRECISE ERFC.PRECISE EXPAND EXPON.DIST
F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FILTERXML FLOOR.MATH FLOOR.PRECISE
FORECAST.ETS FORECAST.ETS.CONFINT FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT
FORECAST.LINEAR FORMULATEXT GAMMA GAMMA.DIST GAMMA.INV GAMMALN.PRECISE GAUSS
GROUPBY HSTACK HYPGEOM.DIST IFNA IFS IMAGE IMCOSH IMCOT IMCSC IMCSCH
IMPORTCSV IMPORTTEXT IMSEC IMSECH IMSINH IMTAN ISFORMULA ISOMITTED
ISOWEEKNUM LAMBDA LET LOGNORM.DIST LOGNORM.INV MAKEARRAY MAP MAXIFS MINIFS
MODE.MULT MODE.SNGL MUNIT NEGBINOM.DIST NORM.DIST NORM.INV NORM.S.DIST
NORM.S.INV NUMBERVALUE PDURATION PERCENTILE.EXC PERCENTILE.INC PERCENTOF
PERCENTRANK.EXC PERCENTRANK.INC PERMUTATIONA PHI PIVOTBY POISSON.DIST
QUARTILE.EXC QUARTILE.INC QUERYSTRING RANDARRAY RANK.AVG RANK.EQ REDUCE
REGEXEXTRACT REGEXREPLACE REGEXTEST RRI SCAN SEC SECH SEQUENCE SHEET SHEETS
SKEW.P SORTBY STDEV.P STDEV.S STOCKHISTORY SWITCH T.DIST T.DIST.2T T.DIST.RT
T.INV T.INV.2T T.TEST TAKE TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT TOCOL
TOROW TRANSLATE TRIMRANGE UNICHAR UNICODE UNIQUE VALUETOTEXT VAR.P VAR.S
VSTACK WEBSERVICE WEIBULL.DIST WRAPCOLS WRAPROWS XLOOKUP XMATCH XOR Z.TEST
`
    .trim()
    .split(/\s+/),
)
const NEWER_YET = new Set(["FILTER", "SORT"])

const HAS_NEWER = new RegExp(
  `(?<![\\w.])(?:${[...NEWER, ...NEWER_YET].join("|").replaceAll(".", String.raw`\.`)})\\(`,
  "i",
)
const PREFIX = /^_xl(?:fn\.(?:_xlws\.)?|ws\.|pm\.)/i

const PARTS = new RegExp(`${TOKENS.source}|[(),;{}]`, "giu")

type Call = {
  name: string
  /** Where the current value starts, and which one it is. */
  start: number
  count: number
  given: { name: string; from: number }[]
}

/** Which of `parts` are names that a `LET` or `LAMBDA` around them gives. */
function givenNames(parts: readonly string[]): ReadonlySet<number> {
  const found = new Set<number>()
  const calls: Call[] = []
  parts.forEach((part, at) => {
    const call = calls.at(-1)
    if (part === "(" || part === "{") {
      const name = part === "(" ? (parts[at - 1]?.toUpperCase() ?? "") : ""
      calls.push({ name, start: at + 1, count: 0, given: [] })
    } else if (part === ")" || part === "}") {
      for (const { name, from } of call?.given ?? [])
        for (let use = from; use < at; use++)
          if (parts[use]?.toUpperCase() === name) found.add(use)
      calls.pop()
    } else if (part === "," && call) {
      const isName =
        call.name === "LAMBDA" || (call.name === "LET" && call.count % 2 === 0)
      const name = parts[call.start]?.toUpperCase()
      if (isName && name && at === call.start + 1)
        call.given.push({ name, from: call.start })
      call.start = at + 1
      call.count++
    }
  })
  return found
}

/** `formula` as a file has it. */
export function toFileNames(formula: string): string {
  if (!HAS_NEWER.test(formula)) return formula
  const matches = [...formula.matchAll(PARTS)]
  const given = givenNames(matches.map(([part]) => part))
  let at = 0
  let result = ""
  matches.forEach(({ 0: part, index }, which) => {
    const isFunction = formula.charAt(index + part.length) === "("
    const name = part.toUpperCase()
    let written = part
    if (given.has(which)) written = `_xlpm.${part}`
    else if (isFunction && NEWER.has(name)) written = `_xlfn.${name}`
    else if (isFunction && NEWER_YET.has(name)) written = `_xlfn._xlws.${name}`
    result += formula.slice(at, index) + written
    at = index + part.length
  })
  return result + formula.slice(at)
}

/** `formula` of a file as it is typed, if it can be written back from that. */
export function fromFileNames(formula: string): string {
  if (!/_xl/i.test(formula)) return formula
  const typed = formula.replace(TOKENS, (token) => token.replace(PREFIX, ""))
  return toFileNames(typed) === formula ? typed : formula
}
