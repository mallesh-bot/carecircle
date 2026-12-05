"use client";

import { useActionState, useId, useState, useTransition } from "react";
import { removeMemberAction, saveElderPhoneAction, sendRemindersNowAction, updateMyNotificationsAction } from "@/app/actions/circle";
import type { ActionState } from "@/lib/action-utils";
import { canRemove } from "@/lib/permissions";
import type { PhoneChannel, Role } from "@/lib/types";
import { fieldA11y, FormStatus } from "./FormStatus";

export interface MemberView {
  id: string;
  name: string;
  role: Role;
  hasEmail: boolean;
  phoneChannel: PhoneChannel;
  notify: boolean;
}

const ROLE_LABEL: Record<Role, string> = { elder: "Elder", caretaker: "Caretaker", family: "Family" };
const CHANNEL_LABEL: Record<PhoneChannel, string> = { none: "", sms: "SMS", whatsapp: "WhatsApp" };

function reachedBy(m: MemberView): string {
  if (!m.notify) return "in-app only";
  const ways = [m.hasEmail && "email", m.phoneChannel !== "none" && CHANNEL_LABEL[m.phoneChannel]].filter(Boolean);
  return ways.length ? `gets ${ways.join(" + ")} reminders` : "in-app only";
}

export function MemberList({ members, meId, viewerRole }: { members: MemberView[]; meId: string; viewerRole: Role }) {
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<ActionState>(null);
  return (
    <>
      <FormStatus state={status} />
      <ul className="flex flex-col gap-2">
        {members.map((m) => (
          <li key={m.id} className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-white px-4 py-3">
            <span className="flex items-center gap-3">
              <span aria-hidden className="grid h-9 w-9 place-items-center rounded-full bg-[var(--brand-soft)] font-bold text-[var(--brand)]">
                {m.name.slice(0, 1).toUpperCase()}
              </span>
              <span>
                <span className="font-semibold">
                  {m.name} {m.id === meId && <span className="font-normal text-[var(--muted)]">(you)</span>}
                </span>
                <span className="block text-xs text-[var(--muted)]">
                  {ROLE_LABEL[m.role]} · {reachedBy(m)}
                </span>
              </span>
            </span>
            {canRemove(viewerRole, m.role, m.id === meId) && (
              <button
                type="button"
                className="btn-ghost text-sm"
                disabled={pending}
                onClick={() => start(async () => setStatus(await removeMemberAction(m.id)))}
                aria-label={`Remove ${m.name}`}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

export function MyNotifications({
  email,
  notify,
  phone,
  phoneChannel,
}: {
  email: string | null;
  notify: boolean;
  phone: string | null;
  phoneChannel: PhoneChannel;
}) {
  const [state, action, pending] = useActionState(updateMyNotificationsAction, null);
  const statusId = useId();
  return (
    <form action={action} className="flex flex-col gap-3" aria-label="My reminder settings">
      <label className="field">
        My email
        <input className="input" type="email" name="email" defaultValue={email ?? ""} autoComplete="email" {...fieldA11y(state, "email", statusId)} />
      </label>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <label className="field">
          My mobile number
          <input
            className="input"
            type="tel"
            name="phone"
            defaultValue={phone ?? ""}
            autoComplete="tel"
            inputMode="tel"
            placeholder="98765 43210"
            aria-describedby="phone-help"
            {...fieldA11y(state, "phone", statusId)}
          />
        </label>
        <label className="field">
          Text me by
          <select className="input" name="phoneChannel" defaultValue={phoneChannel}>
            <option value="none">Don&apos;t text me</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="sms">SMS</option>
          </select>
        </label>
      </div>
      <p id="phone-help" className="-mt-1 text-xs text-[var(--muted)]">
        Missed-dose, refill and appointment alerts. Indian numbers can skip the +91.
      </p>
      <label className="flex min-h-[44px] items-center gap-3">
        <input type="checkbox" name="notify" defaultChecked={notify} className="h-5 w-5" />
        Send me reminders
      </label>
      <FormStatus state={state} id={statusId} />
      <button className="btn-ghost self-start" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </button>
    </form>
  );
}

/** Turns dose-time phone calls to the elder on or off. */
export function ElderPhoneForm({
  elderName,
  maskedPhone,
  callElder,
  available,
}: {
  elderName: string;
  maskedPhone: string | null;
  callElder: boolean;
  available: boolean;
}) {
  const [state, action, pending] = useActionState(saveElderPhoneAction, null);
  const statusId = useId();
  return (
    <form action={action} className="flex flex-col gap-3" aria-label={`Phone calls to ${elderName}`}>
      <label className="field">
        {elderName}&apos;s phone number {maskedPhone && <span className="font-normal text-[var(--muted)]">(saved: {maskedPhone})</span>}
        <input
          className="input"
          type="tel"
          name="elderPhone"
          autoComplete="off"
          inputMode="tel"
          placeholder={maskedPhone ? "Leave blank to keep the saved number" : "98765 43210 — a basic phone or landline works"}
          {...fieldA11y(state, "elderPhone", statusId)}
        />
      </label>
      <label className="flex min-h-[44px] items-center gap-3">
        <input type="checkbox" name="callElder" defaultChecked={callElder} className="h-5 w-5" />
        Call {elderName} at each dose time
      </label>
      {maskedPhone && (
        <label className="flex min-h-[44px] items-center gap-3 text-sm">
          <input type="checkbox" name="removePhone" className="h-5 w-5" />
          Remove the saved number
        </label>
      )}
      {!available && (
        <p className="rounded-xl bg-[var(--warn-soft)] p-3 text-xs text-[var(--warn)]">
          Calls need a Twilio number on this deployment (TWILIO_* settings). You can save the number now; calls start once it&apos;s set up.
        </p>
      )}
      <FormStatus state={state} id={statusId} />
      <button className="btn-ghost self-start" disabled={pending}>
        {pending ? "Saving…" : "Save call settings"}
      </button>
    </form>
  );
}

export function SendRemindersButton() {
  const [state, setState] = useState<ActionState>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-2">
      <button type="button" className="btn-ghost self-start" disabled={pending} onClick={() => start(async () => setState(await sendRemindersNowAction()))}>
        {pending ? "Checking…" : "🔔 Check & send reminders now"}
      </button>
      <FormStatus state={state} />
    </div>
  );
}
