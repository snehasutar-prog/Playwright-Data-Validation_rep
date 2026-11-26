# Dummy test pack - Claim settlement letter

All data in this pack is **fictitious** (example.invalid e-mails, DUMMY-01 registration, made-up brands). Safe to use for testing and demos.

## Files

| File | What it is |
|---|---|
| `Claim_Letter_Data.xml` | The dummy input data (root `GetClaimResponse`, one motor claim). |
| `Data_Fields.xlsx` | 36 data fields: ID, name, XPath, type, format, dummy value, where printed, rules that use it. |
| `Business_Rules.xlsx` | 13 business rules: XPath 1.0 condition, letter section, TRUE / FALSE outcome, result with the dummy XML. |
| `Claim_Settlement_Letter.pdf` | The letter generated from the XML with the rules applied - what the customer receives. |
| `Claim_Settlement_Letter_ANNOTATED.pdf` | The same letter with every data field tagged (blue F-numbers) and every rule framed (green = shown, grey = hidden, with its condition). |
| `README.md` | This file. |

## The dummy claim in one line

Ms Priya Sample, motor claim MTR-2026-118204 (CareSure), loss on 14 September 2026, **partial liability 70%**, assessed $14,850.00, payable $9,645.00 by **bank transfer**, third party insured by Example Mutual, preferred language HI, open 70 days.

## Where the business rules are applied

Conditions are XPath 1.0 against `Claim_Letter_Data.xml`; `Claim` = `/GetClaimResponse/BusinessData/Claim`.

| Rule | Name | Condition | Letter section | Result | What you see in the PDF |
|---|---|---|---|---|---|
| R01 | Brand letterhead | `Claim/brand = 'CareSure'` | Letterhead (page 1 top) | **TRUE** | CareSure Insurance letterhead and footer |
| R02 | Formal salutation | `string-length(normalize-space(Claim/insured/title)) > 0` | Salutation | **TRUE** | "Dear <Title> <LastName>," |
| R03 | Vehicle details table | `Claim/lossType = 'Motor'` | Vehicle details (table) | **TRUE** | Vehicle details table shown |
| R04 | Full liability accepted | `Claim/liability/decision = 'Accepted'` | Liability decision | **FALSE** | Paragraph hidden |
| R05 | Partial liability | `Claim/liability/decision = 'Partial'` | Liability decision | **TRUE** | Partial-liability paragraph with the percentage shown |
| R06 | Excess deduction row | `number(Claim/policy/excess) > 0` | Settlement table | **TRUE** | "Less policy excess" row shown |
| R07 | Payment by bank transfer | `Claim/settlement/paymentMethod = 'BACS'` | Payment | **TRUE** | Bank-transfer paragraph (account ending ****) shown |
| R08 | Payment by cheque | `Claim/settlement/paymentMethod = 'Cheque'` | Payment | **FALSE** | Paragraph hidden |
| R09 | Senior approval note | `number(Claim/settlement/payableAmount) > 10000` | Payment | **FALSE** | Sentence hidden |
| R10 | Injury support | `Claim/injuries/sustained = 'true'` | Injury support | **FALSE** | Section hidden |
| R11 | Third-party recovery | `Claim/thirdParty/@present = 'true'` | Third-party recovery | **TRUE** | Recovery paragraph naming the third-party insurer shown |
| R12 | Interpreter services | `string-length(Claim/insured/preferredLanguage) > 0 and Claim/insured/preferredLanguage != 'EN'` | Interpreter services (box before closing) | **TRUE** | Interpreter services box shown |
| R13 | Delay apology | `number(Claim/daysOpen) > 30` | Opening paragraph | **TRUE** | Apology sentence for the time taken shown |

9 rules are TRUE (content shown) and 4 are FALSE (content hidden), so both paths are covered.

**Either / or pairs:** R04 / R05 (full vs partial liability) and R07 / R08 (bank transfer vs cheque) - exactly one of each pair is TRUE. R01 and R02 always print something: they choose *which* letterhead and *which* salutation.

## Where the data fields are added

| Field | Name | XPath | Printed in section | Printed as | Used by rules |
|---|---|---|---|---|---|
| F01 | LetterDate | `/GetClaimResponse/Header/LetterDate` | Header | 25 November 2026 | - |
| F02 | LetterRef | `/GetClaimResponse/Header/LetterRef` | Header | LTR-2026-004517 | - |
| F03 | Brand | `/GetClaimResponse/BusinessData/Claim/brand` | Letterhead | CareSure | R01 |
| F04 | Title | `/GetClaimResponse/BusinessData/Claim/insured/title` | Address block, Salutation | Ms | R02 |
| F05 | FirstName | `/GetClaimResponse/BusinessData/Claim/insured/firstName` | Address block, Salutation | Priya | - |
| F06 | LastName | `/GetClaimResponse/BusinessData/Claim/insured/lastName` | Address block, Salutation | Sample | R02 |
| F07 | AddressLine1 | `/GetClaimResponse/BusinessData/Claim/insured/address/line1` | Address block | Flat 4, 21 Example Street | R08 |
| F08 | Suburb | `/GetClaimResponse/BusinessData/Claim/insured/address/suburb` | Address block | TESTVILLE | R08 |
| F09 | State | `/GetClaimResponse/BusinessData/Claim/insured/address/state` | Address block | NSW | R08 |
| F10 | Postcode | `/GetClaimResponse/BusinessData/Claim/insured/address/postcode` | Address block | 2000 | R08 |
| F11 | ClaimNumber | `/GetClaimResponse/BusinessData/Claim/claimNumber` | Reference table, Subject, Closing | MTR-2026-118204 | - |
| F12 | PolicyNumber | `/GetClaimResponse/BusinessData/Claim/policy/policyNumber` | Reference table | CSM-55120934 | - |
| F13 | Product | `/GetClaimResponse/BusinessData/Claim/policy/product` | Reference table | Comprehensive Car | - |
| F14 | LossDate | `/GetClaimResponse/BusinessData/Claim/lossDate` | Reference table, Opening | 14 September 2026 | - |
| F15 | LossType | `/GetClaimResponse/BusinessData/Claim/lossType` | - | - (rule only) | R03 |
| F16 | DaysOpen | `/GetClaimResponse/BusinessData/Claim/daysOpen` | - | - (rule only) | R13 |
| F17 | VehicleRegistration | `/GetClaimResponse/BusinessData/Claim/vehicle/registration` | Vehicle details | DUMMY-01 | - |
| F18 | VehicleMake | `/GetClaimResponse/BusinessData/Claim/vehicle/make` | Vehicle details | Toyota | - |
| F19 | VehicleModel | `/GetClaimResponse/BusinessData/Claim/vehicle/model` | Vehicle details | Corolla | - |
| F20 | VehicleYear | `/GetClaimResponse/BusinessData/Claim/vehicle/year` | Vehicle details | 2021 | - |
| F21 | LiabilityDecision | `/GetClaimResponse/BusinessData/Claim/liability/decision` | - | - (rule only) | R04, R05 |
| F22 | LiabilityPercentage | `/GetClaimResponse/BusinessData/Claim/liability/percentage` | Liability decision, Settlement table | 70% | R05 |
| F23 | InjuriesSustained | `/GetClaimResponse/BusinessData/Claim/injuries/sustained` | - | - (rule only) | R10 |
| F24 | ThirdPartyPresent | `/GetClaimResponse/BusinessData/Claim/thirdParty/@present` | - | - (rule only) | R11 |
| F25 | ThirdPartyInsurer | `/GetClaimResponse/BusinessData/Claim/thirdParty/insurer` | Third-party recovery | Example Mutual | R11 |
| F26 | AssessedAmount | `/GetClaimResponse/BusinessData/Claim/settlement/assessedAmount` | Settlement table | $14,850.00 | - |
| F27 | LiabilityShare | `/GetClaimResponse/BusinessData/Claim/settlement/liabilityShare` | Settlement table | $10,395.00 | - |
| F28 | Excess | `/GetClaimResponse/BusinessData/Claim/policy/excess` | Settlement table | $750.00 | R06 |
| F29 | PayableAmount | `/GetClaimResponse/BusinessData/Claim/settlement/payableAmount` | Settlement table, Payment | $9,645.00 | R09 |
| F30 | PaymentMethod | `/GetClaimResponse/BusinessData/Claim/settlement/paymentMethod` | - | - (rule only) | R07, R08 |
| F31 | BankAccountLast4 | `/GetClaimResponse/BusinessData/Claim/settlement/bank/accountLast4` | Payment | 4321 | R07 |
| F32 | PaymentDate | `/GetClaimResponse/BusinessData/Claim/settlement/paymentDate` | Payment | 28 November 2026 | R07 |
| F33 | PreferredLanguage | `/GetClaimResponse/BusinessData/Claim/insured/preferredLanguage` | - | - (rule only) | R12 |
| F34 | HandlerName | `/GetClaimResponse/BusinessData/Claim/handler/name` | Closing, Signature | Sam Dummy | - |
| F35 | HandlerPhone | `/GetClaimResponse/BusinessData/Claim/handler/phone` | Closing | 1800 000 000 | - |
| F36 | HandlerEmail | `/GetClaimResponse/BusinessData/Claim/handler/email` | Closing | claims@example.invalid | - |

Fields marked *rule only* are not printed; they only drive business rules.

## Letter layout - section by section

| # | Section | Data fields | Business rules |
|---|---|---|---|
| 1 | Letterhead and footer | F03 | R01 |
| 2 | Address block | F04-F10 | - |
| 3 | Reference panel (right of address) | F01, F02, F11, F12, F13, F14 | - |
| 4 | Salutation | F04, F05, F06 | R02 |
| 5 | Subject line | F11 | - |
| 6 | Opening paragraph | F14 | R13 (delay apology sentence) |
| 7 | Vehicle details table | F17-F20 | R03 |
| 8 | Our decision | F22 | R04, R05 |
| 9 | Your settlement (table) | F22, F26, F27, F28, F29 | R06 (excess row) |
| 10 | Payment | F29, F31, F32 | R07, R08, R09 |
| 11 | Injury support | - | R10 |
| 12 | Recovering costs from the other party | F25 | R11 |
| 13 | Interpreter services box | - | R12 |
| 14 | Closing and signature | F11, F34, F35, F36 | - |

## How to test other paths

Change one value in the XML and the matching rule flips:

- `brand` -> `HomeSure` - R01: HomeSure letterhead
- empty `insured/title` - R02: "Dear Priya Sample,"
- `lossType` -> `Home` - R03: no vehicle table
- `liability/decision` -> `Accepted` - R04 shown, R05 hidden
- `policy/excess` -> `0.00` - R06: no excess row
- `paymentMethod` -> `Cheque` - R08 shown, R07 hidden
- `payableAmount` -> `12000.00` - R09: senior approval sentence
- `injuries/sustained` -> `true` - R10: injury support section
- `thirdParty/@present` -> `false` - R11 hidden
- `preferredLanguage` -> `EN` - R12 hidden
- `daysOpen` -> `20` - R13 hidden

When you change amounts, keep them consistent: `liabilityShare` = `assessedAmount` x `percentage` / 100, and `payableAmount` = `liabilityShare` - `excess`.
