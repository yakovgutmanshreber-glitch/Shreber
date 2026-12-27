import { api } from "@/lib/client";
import { confirmDialog, uiAlert } from "@/components/AppDialog";

// Delete a transaction. Kesher charges are cancelled in Kesher first; if that is
// no longer possible the user is offered a refund (credit) instead.
export async function deleteTransactionEverywhere(id: number, extra = ""): Promise<boolean> {
  try {
    await api(`/api/transactions/${id}${extra ? `?${extra}` : ""}`, { method: "DELETE" });
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "שגיאה";
    if (msg.includes("עסקה מפוצלת") && !extra.includes("splitConfirm")) {
      if (await confirmDialog(`${msg}\n\nלהמשיך?`)) return deleteTransactionEverywhere(id, "splitConfirm=1");
      return false;
    }
    if (msg.includes("אפשר לזכות")) {
      if (await confirmDialog(`${msg}\n\nלזכות את הלקוח ולמחוק את העסקה?`, { confirmLabel: "זכה ומחק" })) {
        try {
          await api(`/api/transactions/${id}?refund=1${extra ? `&${extra}` : ""}`, { method: "DELETE" });
          return true;
        } catch (e2) {
          await uiAlert(e2 instanceof Error ? e2.message : "שגיאה");
          return false;
        }
      }
      return false;
    }
    await uiAlert(msg);
    return false;
  }
}
