import { api } from "@/lib/client";

// Delete a transaction. Kesher charges are cancelled in Kesher first; if that is
// no longer possible the user is offered a refund (credit) instead.
export async function deleteTransactionEverywhere(id: number, extra = ""): Promise<boolean> {
  try {
    await api(`/api/transactions/${id}${extra ? `?${extra}` : ""}`, { method: "DELETE" });
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "שגיאה";
    if (msg.includes("עסקה מפוצלת") && !extra.includes("splitConfirm")) {
      if (window.confirm(`${msg}\n\nלהמשיך?`)) return deleteTransactionEverywhere(id, "splitConfirm=1");
      return false;
    }
    if (msg.includes("אפשר לזכות")) {
      if (window.confirm(`${msg}\n\nלזכות את הלקוח ולמחוק את העסקה?`)) {
        await api(`/api/transactions/${id}?refund=1${extra ? `&${extra}` : ""}`, { method: "DELETE" });
        return true;
      }
      return false;
    }
    alert(msg);
    return false;
  }
}
