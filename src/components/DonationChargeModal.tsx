"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Modal } from "@/components/ui";
import { ObligationDetailModal } from "@/components/ObligationDetailModal";

type DetailProps = Parameters<typeof ObligationDetailModal>[0];
interface ContactData {
  obligations: (DetailProps["obligation"])[];
  transactions: (DetailProps["transactions"][number] & { obligationId?: number | null })[];
  creditCards: NonNullable<DetailProps["contactCards"]>;
}

// Charge a special donation: opens the donation's obligation with the charge
// panel ready (the same Kesher charge flow used on the contact card). The
// donation must have an obligation first — it is created on demand.
export function DonationChargeModal({
  donation,
  onClose,
  onChanged,
}: {
  donation: { id: number; contactId: number; obligationId: number | null };
  onClose: () => void;
  onChanged: () => void;
}) {
  const [oblId, setOblId] = useState<number | null>(donation.obligationId);
  const [data, setData] = useState<ContactData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadContact = useCallback(async () => {
    setData(await api<ContactData>(`/api/contacts/${donation.contactId}`));
  }, [donation.contactId]);

  useEffect(() => {
    (async () => {
      try {
        let id = oblId;
        if (id == null) {
          const res = await api<{ obligationId?: number; id?: number }>(
            `/api/special-donations/${donation.id}/obligation`,
            { method: "POST" },
          );
          id = res?.obligationId ?? null;
          if (id == null) {
            // Fallback: read the donation's link back from the list.
            const d = await api<{ records: { id: number; obligationId: number | null }[] }>("/api/special-donations");
            id = d.records.find((r) => r.id === donation.id)?.obligationId ?? null;
          }
          if (id == null) throw new Error("לא נוצרה התחייבות");
          setOblId(id);
          onChanged();
        }
        await loadContact();
      } catch (e) {
        setError(e instanceof Error ? e.message : "שגיאה");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const obl = data?.obligations.find((o) => o.id === oblId);
  return (
    <Modal open={true} onClose={onClose} title="חיוב תרומה" wide xwide>
      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      ) : !data || !obl ? (
        <p className="text-sm text-gray-400">טוען…</p>
      ) : (
        <ObligationDetailModal
          obligation={obl}
          transactions={data.transactions.filter((t) => t.obligationId === obl.id)}
          contactId={donation.contactId}
          contactCards={data.creditCards}
          startWithCharge
          onChanged={() => {
            loadContact();
            onChanged();
          }}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}
