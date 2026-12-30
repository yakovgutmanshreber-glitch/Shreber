import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { Sidebar } from "@/components/Sidebar";
import { TodayTasksPopup } from "@/components/TodayTasksPopup";
import { NavMemory } from "@/components/NavMemory";
import { AppDialogHost } from "@/components/AppDialog";
import { Prefetch } from "@/components/Prefetch";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session) redirect("/login");

  return (
    <div className="min-h-screen">
      <Sidebar
        userName={session.user.name ?? session.user.email ?? "משתמש"}
        role={session.user.role}
      />
      <main className="min-h-screen pt-14 md:mr-[76px] md:pt-0 lg:mr-[264px]">
        <div className="mx-auto w-full max-w-[1800px] px-3 py-5 sm:px-8 sm:py-8 lg:px-10">{children}</div>
      </main>
      <TodayTasksPopup />
      <NavMemory />
      <AppDialogHost />
      <Prefetch />
    </div>
  );
}
