/** A Hover job is prepared in the background for a BOOKED lead (it has an appointment) that includes roofing. Nothing else triggers it. */
export function shouldPrepareHoverJob(b: { appointmentAt: Date | null | undefined; divisions: readonly string[] }): boolean {
  return b.appointmentAt instanceof Date && !Number.isNaN(b.appointmentAt.getTime()) && b.divisions.includes("roofing");
}
