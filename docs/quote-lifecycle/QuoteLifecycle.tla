---- MODULE QuoteLifecycle ----
EXTENDS FiniteSets

VARIABLES server, phone, link, page, queued, copyId, wasFrozen

vars == <<server, phone, link, page, queued, copyId, wasFrozen>>

Servers == {"draft", "sent", "approved", "declined", "expired"}
Pages == {"none", "open", "stale"}
SourceId == 1

Decided(status) == status \in {"approved", "declined", "expired"}

TypeOK ==
  /\ server \in Servers
  /\ phone \in Servers
  /\ link \in {"none", "live"}
  /\ page \in Pages
  /\ queued \in BOOLEAN
  /\ copyId \in {0, 2}
  /\ wasFrozen \in BOOLEAN

Init ==
  /\ server = "draft"
  /\ phone = "draft"
  /\ link = "none"
  /\ page = "none"
  /\ queued = FALSE
  /\ copyId = 0
  /\ wasFrozen = FALSE

Freeze(next) == wasFrozen' = (wasFrozen \/ next # "draft")

MintLink ==
  /\ server = "draft"
  /\ link = "none"
  /\ link' = "live"
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, page, queued, copyId>>

OpenPage ==
  /\ link = "live"
  /\ page = "none"
  /\ page' = "open"
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, link, queued, copyId>>

RefreshWhileOpen ==
  /\ server = "draft"
  /\ link = "live"
  /\ page = "open"
  /\ page' = "stale"
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, link, queued, copyId>>

CustomerApproves ==
  /\ link = "live"
  /\ server \in {"draft", "sent"}
  /\ server' = "approved"
  /\ Freeze(server')
  /\ UNCHANGED <<phone, link, page, queued, copyId>>

CustomerDeclines ==
  /\ link = "live"
  /\ server \in {"draft", "sent"}
  /\ server' = "declined"
  /\ Freeze(server')
  /\ UNCHANGED <<phone, link, page, queued, copyId>>

ConfirmShare ==
  /\ phone = "draft"
  /\ phone' = "sent"
  /\ queued' = TRUE
  /\ Freeze(server)
  /\ UNCHANGED <<server, link, page, copyId>>

SharePutLands ==
  /\ queued = TRUE
  /\ queued' = FALSE
  /\ IF server = "draft" THEN server' = "sent" ELSE server' = server
  /\ Freeze(server')
  /\ UNCHANGED <<phone, link, page, copyId>>

Expire ==
  /\ server = "sent"
  /\ link = "live"
  /\ server' = "expired"
  /\ Freeze(server')
  /\ UNCHANGED <<phone, link, page, queued, copyId>>

Login ==
  /\ IF queued /\ server = "draft"
       THEN phone' = "sent"
       ELSE phone' = server
  /\ Freeze(server)
  /\ UNCHANGED <<server, link, page, queued, copyId>>

Duplicate ==
  /\ copyId = 0
  /\ copyId' = 2
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, link, page, queued>>

Rest ==
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, link, page, queued, copyId>>

Next ==
  \/ MintLink
  \/ OpenPage
  \/ RefreshWhileOpen
  \/ CustomerApproves
  \/ CustomerDeclines
  \/ ConfirmShare
  \/ SharePutLands
  \/ Expire
  \/ Login
  \/ Duplicate
  \/ Rest

Spec == Init /\ [][Next]_vars

PhoneNotLeftOnDraft == Decided(server) => phone # "draft"

PhoneNotLeftOnSent == Decided(server) => phone # "sent"

CustomerSawTheTotal == page # "stale" \/ server \notin {"approved", "declined"}

NoThaw == wasFrozen => server # "draft"

DuplicateDoesNotShareId == copyId # SourceId

====
