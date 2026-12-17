import { z } from "zod";
export function parseReferralContact(form: FormData) {
  if (form.get("consent") !== "yes") return null;
  const rawEmail = form.get("email"), rawPhone = form.get("phone");
  if (typeof rawEmail !== "string" || typeof rawPhone !== "string" || rawPhone.length > 24) return null;
  const email = z.string().trim().toLowerCase().email().max(254).safeParse(rawEmail);
  if (!email.success || !/^\+?[0-9 ()-]+$/.test(rawPhone.trim())) return null;
  let phone = rawPhone.trim().replace(/\D/g,"");
  if (!rawPhone.trim().startsWith("+") && (phone.length===10 || phone.length===11)) phone="55"+phone;
  if (!/^[1-9][0-9]{9,14}$/.test(phone)) return null;
  return { email: email.data, phone: "+"+phone };
}
