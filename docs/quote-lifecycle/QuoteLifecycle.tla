---- MODULE QuoteLifecycle ----
EXTENDS FiniteSets

CONSTANTS RejectUnseen, AdoptDecided, BlockReshare, CopyDecided

ASSUME
  /\ RejectUnseen \in BOOLEAN
  /\ AdoptDecided \in BOOLEAN
  /\ BlockReshare \in BOOLEAN
  /\ CopyDecided \in BOOLEAN

VARIABLES
  server, phone, link, page, queued, copyId, wasFrozen,
  screen, markServer, reshareAfterDecision

vars == <<
  server, phone, link, page, queued, copyId, wasFrozen,
  screen, markServer, reshareAfterDecision
>>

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
  /\ screen \in (Servers \cup {"closed"})
  /\ markServer \in (Servers \cup {"idle"})
  /\ reshareAfterDecision \in BOOLEAN

Init ==
  /\ server = "draft"
  /\ phone = "draft"
  /\ link = "none"
  /\ page = "none"
  /\ queued = FALSE
  /\ copyId = 0
  /\ wasFrozen = FALSE
  /\ screen = "closed"
  /\ markServer = "idle"
  /\ reshareAfterDecision = FALSE

Freeze(next) == wasFrozen' = (wasFrozen \/ next # "draft")

MintLink ==
  /\ server = "draft"
  /\ link = "none"
  /\ link' = "live"
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, page, queued, copyId, screen, markServer, reshareAfterDecision>>

OpenPage ==
  /\ link = "live"
  /\ page = "none"
  /\ page' = "open"
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, link, queued, copyId, screen, markServer, reshareAfterDecision>>

RefreshWhileOpen ==
  /\ server = "draft"
  /\ link = "live"
  /\ page = "open"
  /\ page' = "stale"
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, link, queued, copyId, screen, markServer, reshareAfterDecision>>

ReloadPage ==
  /\ page = "stale"
  /\ page' = "open"
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, link, queued, copyId, screen, markServer, reshareAfterDecision>>

Decide(next) ==
  /\ link = "live"
  /\ server \in {"draft", "sent"}
  /\ ~(RejectUnseen /\ page = "stale")
  /\ server' = next
  /\ Freeze(server')
  /\ UNCHANGED <<phone, link, page, queued, copyId, screen, markServer, reshareAfterDecision>>

CustomerApproves == Decide("approved")
CustomerDeclines == Decide("declined")

ConfirmShare ==
  /\ phone = "draft"
  /\ ~(BlockReshare /\ Decided(server))
  /\ phone' = "sent"
  /\ queued' = TRUE
  /\ markServer' = "idle"
  /\ reshareAfterDecision' = (reshareAfterDecision \/ Decided(server))
  /\ Freeze(server)
  /\ UNCHANGED <<server, link, page, copyId, screen>>

SharePutLands ==
  /\ queued = TRUE
  /\ queued' = FALSE
  /\ markServer' = server
  /\ IF server = "draft" THEN
       server' = "sent" /\ UNCHANGED phone
     ELSE IF AdoptDecided /\ Decided(server) THEN
       phone' = server /\ UNCHANGED server
     ELSE
       UNCHANGED <<server, phone>>
  /\ Freeze(server')
  /\ UNCHANGED <<link, page, copyId, screen, reshareAfterDecision>>

Expire ==
  /\ server = "sent"
  /\ link = "live"
  /\ server' = "expired"
  /\ Freeze(server')
  /\ UNCHANGED <<phone, link, page, queued, copyId, screen, markServer, reshareAfterDecision>>

Login ==
  /\ IF queued /\ server = "draft"
       THEN phone' = "sent"
       ELSE phone' = server
  /\ Freeze(server)
  /\ UNCHANGED <<server, link, page, queued, copyId, screen, markServer, reshareAfterDecision>>

OpenQuote ==
  /\ screen' = server
  /\ IF CopyDecided /\ Decided(server) THEN phone' = server ELSE UNCHANGED phone
  /\ Freeze(server)
  /\ UNCHANGED <<server, link, page, queued, copyId, markServer, reshareAfterDecision>>

Duplicate ==
  /\ copyId = 0
  /\ copyId' = 2
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, link, page, queued, screen, markServer, reshareAfterDecision>>

Rest ==
  /\ Freeze(server)
  /\ UNCHANGED <<server, phone, link, page, queued, copyId, screen, markServer, reshareAfterDecision>>

Next ==
  \/ MintLink
  \/ OpenPage
  \/ RefreshWhileOpen
  \/ ReloadPage
  \/ CustomerApproves
  \/ CustomerDeclines
  \/ ConfirmShare
  \/ SharePutLands
  \/ Expire
  \/ Login
  \/ OpenQuote
  \/ Duplicate
  \/ Rest

Spec == Init /\ [][Next]_vars

CustomerSawTheTotal == page # "stale" \/ server \notin {"approved", "declined"}

SentMarkAdoptsDecision ==
  markServer \in Servers /\ Decided(markServer) /\ server = markServer => phone = server

NoReshareAfterDecision == ~reshareAfterDecision

QuoteScreenShowsDecision ==
  screen \in Servers /\ screen = server /\ Decided(server) => phone = server

NoThaw == wasFrozen => server # "draft"

DuplicateDoesNotShareId == copyId # SourceId

PhoneNotLeftOnDraft == Decided(server) => phone # "draft"

PhoneNotLeftOnSent == Decided(server) => phone # "sent"

====
