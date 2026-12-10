import Link from "next/link";
import { getUser, requireWorkspace, canEdit } from "@/lib/auth";
import { PageHeader, EmptyState } from "@/components/app/page-header";
import { Button } from "@/components/ui/button";
import { NewOfferForm } from "@/components/offers/new-offer-form";
import { getSignerDefault } from "@/lib/data/signer";

/** Adding a URL opens it in a headless browser from the server action: a launch and a page load or two fit in two minutes. */
export const maxDuration = 120;

export const metadata = { title: "New offer" };

export default async function NewOfferPage() {
  const { role, workspace } = await requireWorkspace();
  if (!canEdit(role)) {
    return (
      <>
        <PageHeader title="New offer" />
        <EmptyState
          title="View-only access"
          description="Only owners and editors can add offers to this workspace."
          action={
            <Button asChild variant="outline">
              <Link href="/app/offers">Back to offers</Link>
            </Button>
          }
        />
      </>
    );
  }
  const signerDefault = await getSignerDefault(workspace.id);
  // what is typed and left unsent is kept in the browser under the account and the workspace it was typed in
  const user = await getUser();
  const draftScope = user ? `${user.id}:${workspace.id}` : null;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="New offer" description="Paste a link or say what you are selling. It is read into a brief and a list of facts you can check. Everything else is optional." />
      <NewOfferForm signerDefault={signerDefault} draftScope={draftScope} />
    </div>
  );
}
