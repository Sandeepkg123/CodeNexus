// Credit packs. Amounts are in paise (Razorpay's smallest INR unit).
// These are one-time packs: credits never expire and never reset.
export const PLANS = {
  pro: { name: "pro", label: "Pro", amount: 299 * 100, credits: 500 },
  team: { name: "team", label: "Team", amount: 799 * 100, credits: 2000 },
};

export const CURRENCY = "INR";
