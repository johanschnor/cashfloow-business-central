# Cashfloow til Business Central

Spørg Claude, om pengene slår til. Cashfloow læser regnskabet i Microsoft Dynamics 365 Business Central og giver Claude færdige analyser: likviditetsprognose, kunder der binder penge, leverandører, salgsprognose, lager og genbestilling. Gratis, åben kildekode (MIT), kører på din egen computer. Ikke tilknyttet Microsoft. [English](README.md).

## Privatliv

- **Privatpersoner er skjult.** Claude ser `[[PERSON_1]]` i stedet for navnet. Kunder af typen Person skjules altid; ellers vurderes navnet, og det kan tage fejl.
- **Kun læsning.** Cashfloow sender kun GET-kald, og rettighedssættet D365 READ kan ikke skrive.
- **Telefon, mail og adresser hentes ikke**, og regnskabet gemmes ikke på disken.
- **Lokal log:** `~/.cashfloow/audit.jsonl` viser, hvornår hvert værktøj blev kaldt, og hvor mange værdier der blev skjult, aldrig selve værdierne. Slå den fra med `CASHFLOOW_AUDIT_LOG=off`.

## Opsætning

Du skal have Business Central **online** og en administrator til trin 1–3.

1. **Registrér en app** i [Microsoft Entra](https://entra.microsoft.com): App registrations → New registration, single tenant, ingen redirect URI. Kopiér *Application (client) ID* og *Directory (tenant) ID*.
2. **Giv den adgang til API'et:** API permissions → Dynamics 365 Business Central → Application permissions → `API.ReadWrite.All` → Grant admin consent. Navnet siger skriv, men hvad appen må, bestemmes i trin 3. Lav derefter en client secret, og kopiér dens *værdi*.
3. **Giv den lov til at læse, og kun læse:** åbn siden **Microsoft Entra-applikationer** i Business Central → Ny. Indsæt client id, sæt status til *Aktiveret*, og tilføj rettighedssættet **D365 READ**.
4. **Installér** [cashfloow-business-central.mcpb](https://github.com/johanschnor/cashfloow-business-central/releases/latest/download/cashfloow-business-central.mcpb) i Claude Desktop, og udfyld felterne. Slå *English* fra for dansk. Skriv aldrig nøglerne i chatten.

Andre MCP-klienter, øvrige indstillinger og hvor tallene kommer fra: se [README.md](README.md). Sæt `CASHFLOOW_LANG=da` for dansk.
