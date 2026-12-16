// Public settings. The publishable key is meant to be public: on its own it can read nothing,
// because every table is locked by Row Level Security. Never put a secret or service key here.
export const SUPABASE_URL = "https://dimlmblcevpfrmvcgjrb.supabase.co";
export const SUPABASE_KEY = "sb_publishable_kOB1Qn74UNWNodsP0Oppfw_vF6m2IBe";

// The shared house login. ".invalid" can never receive mail, so nobody can use "forgot password"
// to take it over; its password is what housemates type on the welcome screen.
export const HOUSE_EMAIL = "house@dorset-hq.invalid";
