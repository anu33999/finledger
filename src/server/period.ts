import "server-only";
import { cookies } from "next/headers";
import { fyOf } from "./org";
import { todayISO } from "@/lib/status";

export async function currentPeriod(sp?: { from?: string; to?: string }) {
  const jar = await cookies();
  const fyStart = Number(jar.get("fy")?.value) || fyOf(todayISO()).startYear;
  const fy = { label: `FY ${fyStart}-${String((fyStart + 1) % 100).padStart(2, "0")}`, from: `${fyStart}-04-01`, to: `${fyStart + 1}-03-31`, startYear: fyStart };
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  return { fy, from: sp?.from && iso.test(sp.from) ? sp.from : fy.from, to: sp?.to && iso.test(sp.to) ? sp.to : fy.to };
}
