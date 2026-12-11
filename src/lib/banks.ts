/**
 * Indian banks: the 4-letter code every IFSC of the bank starts with, and the account
 * number lengths the bank issues. Banks don't publish a single official length; these are
 * the formats in use, including older ones some banks still carry (listed after the main one).
 */
export interface BankInfo {
  name: string;
  code: string; // first 4 letters of the IFSC
  lengths: number[]; // allowed account number lengths, most common first
  aliases?: string[];
}

export const BANKS: BankInfo[] = [
  { name: "State Bank of India", code: "SBIN", lengths: [11, 17], aliases: ["SBI"] },
  { name: "HDFC Bank", code: "HDFC", lengths: [14, 13] },
  { name: "ICICI Bank", code: "ICIC", lengths: [12] },
  { name: "Axis Bank", code: "UTIB", lengths: [15, 12] },
  { name: "Kotak Mahindra Bank", code: "KKBK", lengths: [14, 10, 16], aliases: ["Kotak Bank"] },
  { name: "Bank of Baroda", code: "BARB", lengths: [14], aliases: ["BOB"] },
  { name: "Punjab National Bank", code: "PUNB", lengths: [16], aliases: ["PNB"] },
  { name: "Canara Bank", code: "CNRB", lengths: [13, 12] },
  { name: "Union Bank of India", code: "UBIN", lengths: [15] },
  { name: "Bank of India", code: "BKID", lengths: [15] },
  { name: "Indian Bank", code: "IDIB", lengths: [10, 9] },
  { name: "Central Bank of India", code: "CBIN", lengths: [10] },
  { name: "Indian Overseas Bank", code: "IOBA", lengths: [15] },
  { name: "UCO Bank", code: "UCBA", lengths: [14] },
  { name: "Bank of Maharashtra", code: "MAHB", lengths: [11] },
  { name: "Punjab & Sind Bank", code: "PSIB", lengths: [14] },
  { name: "IDBI Bank", code: "IBKL", lengths: [16, 15] },
  { name: "IDFC FIRST Bank", code: "IDFB", lengths: [11, 10] },
  { name: "IndusInd Bank", code: "INDB", lengths: [12, 13, 14] },
  { name: "Yes Bank", code: "YESB", lengths: [15] },
  { name: "Federal Bank", code: "FDRL", lengths: [14] },
  { name: "RBL Bank", code: "RATN", lengths: [12, 14] },
  { name: "South Indian Bank", code: "SIBL", lengths: [16] },
  { name: "Karur Vysya Bank", code: "KVBL", lengths: [16] },
  { name: "City Union Bank", code: "CIUB", lengths: [15] },
  { name: "Bandhan Bank", code: "BDBL", lengths: [14] },
  { name: "AU Small Finance Bank", code: "AUBL", lengths: [16] },
  { name: "Standard Chartered Bank", code: "SCBL", lengths: [11] },
  { name: "HSBC", code: "HSBC", lengths: [12, 9] },
  { name: "Citibank", code: "CITI", lengths: [10] },
];

export const OTHER_BANK = "Other / Custom Bank";
/** Any bank not in the list: the range RBI-regulated banks use in practice. */
export const GENERIC_LENGTH = { min: 9, max: 18 };

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
export const findBank = (name: string) => BANKS.find((b) => norm(b.name) === norm(name) || b.aliases?.some((a) => norm(a) === norm(name)));
export const bankByIfsc = (ifsc: string) => BANKS.find((b) => ifsc.toUpperCase().startsWith(b.code));

export const lengthText = (b: BankInfo) => {
  const [main, ...old] = b.lengths;
  return old.length ? `${main} digits (older accounts: ${old.join(" or ")})` : `${main} digits`;
};

/** Returns an error message, or null when the IFSC fits the chosen bank. */
export function ifscError(bankName: string, ifscRaw: string): string | null {
  const ifsc = ifscRaw.trim().toUpperCase();
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) return "IFSC is 11 characters: 4 letters, a zero, then 6 letters or digits";
  const bank = findBank(bankName);
  const owner = bankByIfsc(ifsc);
  if (bank && !ifsc.startsWith(bank.code)) return `${bank.name} IFSC codes start with ${bank.code}0${owner ? `. ${ifsc.slice(0, 4)} is ${owner.name}` : ""}`;
  if (!bank && owner) return `This IFSC belongs to ${owner.name}. Pick it from the bank list instead`;
  return null;
}

/** Returns an error message, or null when the length fits the chosen bank. */
export function accountNumberError(bankName: string, numberRaw: string): string | null {
  const n = numberRaw.trim();
  if (!/^\d+$/.test(n)) return "Account number must contain digits only";
  const bank = findBank(bankName);
  if (bank) return bank.lengths.includes(n.length) ? null : `${bank.name} account numbers are ${lengthText(bank)}. This one has ${n.length}`;
  return n.length < GENERIC_LENGTH.min || n.length > GENERIC_LENGTH.max ? `Account number must be ${GENERIC_LENGTH.min}–${GENERIC_LENGTH.max} digits` : null;
}
