export const title = "Quote lifecycle";

const decided = (status) =>
  status === "approved" || status === "declined" || status === "expired";

export const state = (v) => {
  if (v.reshareAfterDecision) return "Share marked sent after the customer decided";
  if (decided(v.markServer) && v.server === v.markServer && v.phone !== v.server) {
    return "Sent mark finished and left the phone on sent";
  }
  if (decided(v.server) && v.screen === v.server && v.phone !== v.server) {
    return "Quote screen is open on the old status";
  }
  if ((v.server === "approved" || v.server === "declined") && v.page === "stale") {
    return "Customer answered a total they were not shown";
  }
  if (v.server === "expired" && v.phone === "sent") {
    return "Link expired, phone still says sent";
  }
  if (decided(v.server) && v.phone === "sent") {
    return "Customer decided, phone still says sent";
  }
  if (decided(v.server) && v.phone === "draft") {
    return "Customer decided, phone still shows a draft";
  }
  if (v.server === "approved" && v.phone === "approved") return "Approved";
  if (v.server === "declined" && v.phone === "declined") return "Declined";
  if (v.server === "expired" && v.phone === "expired") return "Expired";
  if (v.page === "stale" && v.server === "draft") return "Customer is looking at an old total";
  if (v.page === "open" && v.server === "draft") return "Customer has the page open";
  if (v.link === "live" && v.server === "draft" && v.phone === "draft") return "Approval link is out";
  if (v.server === "draft" && v.phone === "sent" && v.link === "live") {
    return "Sent on the phone, approval link is out";
  }
  if (v.server === "draft" && v.phone === "sent") return "Sent on the phone, not on the server yet";
  if (v.server === "draft") return "Draft";
  if (v.server === "sent" && v.phone === "sent") return "Sent";
  return "Server " + v.server + ", phone " + v.phone;
};

export const group = (v) => {
  const label = state(v);
  if (
    label === "Customer answered a total they were not shown"
    || label === "Sent mark finished and left the phone on sent"
    || label === "Share marked sent after the customer decided"
    || label === "Quote screen is open on the old status"
  ) {
    return "Broken";
  }
  if (
    label === "Link expired, phone still says sent"
    || label === "Customer decided, phone still says sent"
    || label === "Customer decided, phone still shows a draft"
    || label === "Customer is looking at an old total"
  ) {
    return "Waiting";
  }
  if (label === "Approved" || label === "Declined" || label === "Expired") return "Decided";
  if (
    label === "Sent"
    || label === "Sent on the phone, not on the server yet"
    || label === "Sent on the phone, approval link is out"
  ) {
    return "Waiting";
  }
  return "Draft";
};

export const colors = {
  Draft: "blue",
  Waiting: "orange",
  Decided: "teal",
  Broken: "pink",
};

export const step = (action, from, to) => {
  if (action === "Rest" || action === "Duplicate" || action === "Login") {
    if (action === "Login" && from.phone !== from.server && !(from.queued && from.server === "draft")) {
      if (from.server === "approved") return "you sign in again [approved on the server]";
      if (from.server === "declined") return "you sign in again [declined on the server]";
      if (from.server === "expired") return "you sign in again [expired on the server]";
      return "you sign in again";
    }
    return null;
  }
  if (action === "OpenQuote") {
    if (from.screen !== from.server && decided(from.server)) return "you open the quote";
    return null;
  }
  if (action === "ReloadPage") return "the customer opens the link again";
  if (action === "MintLink") return "you create the approval link";
  if (action === "OpenPage") {
    if (from.phone === "sent") return null;
    return "the customer opens the link";
  }
  if (action === "RefreshWhileOpen") return "you send again with a new total";
  if (action === "CustomerApproves" || action === "CustomerDeclines") {
    if (from.page === "stale" && from.server === "sent") return null;
    if (from.page === "stale") return "the customer answers the old total";
    if (from.page === "open" && from.phone === "sent") return null;
    if (from.phone === "sent") return "the customer answers while the phone says sent";
    return "the customer answers";
  }
  if (action === "ConfirmShare") {
    const decidedServer = from.server === "approved" || from.server === "declined" || from.server === "expired";
    return decidedServer
      ? "you confirm the share [after the customer decided]"
      : "you confirm the share";
  }
  if (action === "SharePutLands") {
    if (from.server !== "draft" && to && decided(to.phone) && to.phone === to.server) {
      return "the phone takes the decision and drops the mark";
    }
    if (from.page === "open" || from.page === "stale") return null;
    return from.server === "draft"
      ? "the sent mark reaches the server"
      : "the server rejects the sent mark";
  }
  if (action === "Expire") return "the approval link expires";
  return null;
};
