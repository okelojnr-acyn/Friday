import { WaitingForYou } from "../../minions/TeamPage";

/** People > Approvals: what's waiting for this person's decision, the same
 * lists a manager sees in the staff app's Team page. Owners and admins see
 * what nobody below them can approve (no manager, or over their limits);
 * limits are set in Business settings > Approvals. */
export function ApprovalsPage() {
  return (
    <div className="page minions-page">
      <div className="page-header">
        <h1 className="page-title">Approvals</h1>
      </div>
      <WaitingForYou />
    </div>
  );
}
