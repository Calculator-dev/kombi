"use client";

import { useState } from "react";
import { BRANDS, FUELS, featuresFor, GEARBOXES, PLAN_INFO, guessBrand, kindOf, planVans, vanDetailsSchema, type BrandId, type FeatureId, type VanDetails } from "@kombi/shared";
import { BrandLogo } from "../BrandLogo";
import { ServicesPanel } from "./ServicesPanel";
import { VideoUpload } from "./VideoUpload";
import { ApiError, adminApi, looksSpherical } from "@/lib/api";
import { km } from "@/lib/format";
import { PhotoManager } from "./PhotoManager";
import { SpinManager } from "./SpinManager";
import { SettingsPanel } from "./SettingsPanel";
import { ContractForm } from "./ContractForm";
import { TermsForm } from "./TermsForm";
import type { Me, OwnerVan } from "./types";

const STATUS = { draft: "Skica", published: "Objavljen" };

interface Props {
  me: Me;
  vans: OwnerVan[];
  onChange: (v: OwnerVan[]) => void;
}

/** The owner's vans; pick one to edit, or add a new one. */
export function VansPanel({ me, vans, onChange }: Props) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const replace = (v: OwnerVan) => onChange(vans.some((x) => x.id === v.id) ? vans.map((x) => (x.id === v.id ? v : x)) : [...vans, v]);

  if (editing === "new") {
    return (
      <>
        <BackLink onClick={() => setEditing(null)} />
        <h1 className="display h-lg">Novo vozilo</h1>
        <DetailsForm
          onSaved={(v) => {
            replace(v);
            setEditing(v.id);
          }}
        />
      </>
    );
  }
  const current = vans.find((v) => v.id === editing);
  if (current) {
    return (
      <VanEditor
        me={me}
        van={current}
        onBack={() => setEditing(null)}
        onSaved={replace}
        onDeleted={() => {
          onChange(vans.filter((v) => v.id !== current.id));
          setEditing(null);
        }}
      />
    );
  }

  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 16 }}>
        <h1 className="display h-lg">Kombiji i auta</h1>
        <button type="button" className="btn-dark" onClick={() => setEditing("new")}>+ Dodaj vozilo</button>
      </div>
      {me.role !== "admin" && (
        <p className="caption">
          Paket {PLAN_INFO[me.plan].label}: na stranici može biti {planVans(me.plan)}
          {PLAN_INFO[me.plan].limit && (() => {
            const live = vans.filter((v) => v.status === "published" && v.ownerId === me.id);
            const of = (kind: string) => live.filter((v) => kindOf(v.category) === kind).length;
            const limit = PLAN_INFO[me.plan].limit!;
            return "each" in limit
              ? ` (objavljeno: kombija ${of("van")} od ${limit.each}, auta ${of("car")} od ${limit.each}, motora ${of("moto")} od ${limit.each})`
              : ` (objavljeno: ${live.length} od ${limit.total})`;
          })()}.
          {me.plan !== "gold" && " Za više vozila pogledajte pakete u Profilu."}
        </p>
      )}
      {vans.length === 0 && (
        <p className="empty">Još nemate vozilo. Dodajte kombi, auto ili motor: osnovni podaci, fotografije, cijene, i objavite.</p>
      )}
      <div className="van-admin-list">
        {vans.map((v) => (
          <button key={v.id} type="button" className="van-admin-row" onClick={() => setEditing(v.id)}>
            {v.photos[0] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={v.photos[0].thumbUrl} alt="" width={120} height={90} />
            ) : (
              <span className="no-photo">Bez slike</span>
            )}
            <span className="who">
              <strong>{v.name}</strong>
              <span className="meta dim">
                {v.year}, {v.seats} sjedišta, {v.location} · {v.pricing.priceOnRequest ? "cijena po dogovoru" : `od ${km(v.pricing.dailyRate)}/dan`}
              </span>
            </span>
            <span className="badge" data-s={v.status === "published" ? "confirmed" : "pending"}>{STATUS[v.status]}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function BackLink({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="link" onClick={onClick} style={{ alignSelf: "flex-start" }}>
      ← Sva vozila
    </button>
  );
}

function VanEditor({
  me,
  van,
  onBack,
  onSaved,
  onDeleted,
}: {
  me: Me;
  van: OwnerVan;
  onBack: () => void;
  onSaved: (v: OwnerVan) => void;
  onDeleted: () => void;
}) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);

  async function setStatus(status: "draft" | "published") {
    setBusy(true);
    setMsg(null);
    try {
      onSaved(await adminApi<OwnerVan>(`/vans/${van.id}/status`, { method: "PATCH", json: { status } }));
      setMsg({
        ok: true,
        text:
          status === "draft"
            ? "Vozilo je sakriveno sa stranice."
            : me.status === "approved"
              ? "Vozilo je objavljeno."
              : "Vozilo je spremno. Pojavit će se na stranici kad odobrimo vaš račun.",
      });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Nije uspjelo." });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm(`Obrisati ${van.name}? Fotografije i cijene se brišu zauvijek.`)) return;
    setDeleteError(null);
    setDeleting(true);
    try {
      await adminApi(`/vans/${van.id}`, { method: "DELETE" });
      onDeleted();
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "Nije obrisano.");
    } finally {
      setDeleting(false);
    }
  }

  const live = van.status === "published";
  return (
    <>
      <BackLink onClick={onBack} />
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 16 }}>
        <div>
          <h1 className="display h-lg">{van.name}</h1>
          <p className="mono" style={{ margin: "8px 0 0", color: "var(--muted)" }}>
            {STATUS[van.status]}
            {live && (
              <>
                {" · "}
                <a href={`/kombi/${van.slug}`} target="_blank" rel="noreferrer">/kombi/{van.slug}</a>
              </>
            )}
          </p>
        </div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          {live ? (
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => setStatus("draft")}>Sakrij</button>
          ) : (
            <button type="button" className="btn-dark" disabled={busy} onClick={() => setStatus("published")}>Objavi</button>
          )}
        </div>
      </div>
      {msg && <p className={msg.ok ? "ok-box" : "alert"} role="status">{msg.text}</p>}

      <section>
        <h2 className="display h-md" style={{ marginBottom: 8 }}>Fotografije</h2>
        <PhotoManager van={van} onSaved={onSaved} />
      </section>

      <section>
        <h2 className="display h-md" style={{ marginBottom: 8 }}>360° pogled</h2>
        <SpinManager van={van} onSaved={onSaved} />
        <div style={{ marginTop: 24 }}>
          <h3 style={{ margin: "0 0 6px", fontSize: 17 }}>Video obilaska</h3>
          <p className="caption" style={{ margin: "0 0 12px" }}>
            Polako obiđite vozilo s telefonom (i unutrašnjost, ako želite), ili dodajte video sa 360° kamere, izvezen kao MP4.
            Prikazuje se uz 360° pogled. MP4 ili MOV, do 500 MB.
          </p>
          <VideoUpload<OwnerVan>
            path={`/vans/${van.id}/spin-video/upload`}
            label="Dodaj video"
            current={van.spinVideo}
            onDone={onSaved}
            onRemove={async () => onSaved(await adminApi<OwnerVan>(`/vans/${van.id}/spin-video`, { method: "DELETE" }))}
            extra={async (file) => ({ spherical: await looksSpherical(file) })}
          />
          {van.spinVideo && (
            <label className="check" style={{ marginTop: 12 }}>
              <input
                type="checkbox"
                checked={Boolean(van.spinVideo.spherical)}
                onChange={async (e) => {
                  try {
                    onSaved(await adminApi<OwnerVan>(`/vans/${van.id}/spin-video`, { method: "PATCH", json: { spherical: e.target.checked } }));
                  } catch (err) {
                    alert(err instanceof Error ? err.message : "Nije sačuvano.");
                  }
                }}
              />
              <span>
                Ovo je 360° video (snimljen 360 kamerom, npr. Insta360 ili GoPro Max): kupci ga gledaju okrećući se prstom.
                Prepoznajemo ga sami kad je video duplo širi nego viši.
              </span>
            </label>
          )}
        </div>
      </section>

      <section>
        <h2 className="display h-md" style={{ marginBottom: 8 }}>Podaci</h2>
        <DetailsForm van={van} onSaved={onSaved} />
      </section>

      <section>
        <h2 className="display h-md" style={{ marginBottom: 8 }}>Servisna historija</h2>
        <ServicesPanel key={`services-${van.id}`} vanId={van.id} />
      </section>

      <SettingsPanel
        key={van.id}
        settings={van.pricing}
        onSave={async (pricing) => {
          const saved = await adminApi<OwnerVan>(`/vans/${van.id}/pricing`, { method: "PUT", json: pricing });
          onSaved(saved);
          return saved.pricing;
        }}
      />

      <TermsForm key={`terms-${van.id}`} van={van} onSaved={onSaved} />

      <ContractForm key={`contract-${van.id}`} van={van} onSaved={onSaved} />

      <section className="danger-zone">
        <h2 className="display h-md" style={{ marginBottom: 8 }}>Brisanje</h2>
        <p className="lead">
          Odbijeni i otkazani upiti brišu se zajedno s vozilom. Vozilo s potvrđenim rezervacijama ili upitima na čekanju
          ne može se obrisati; sakrijte ga umjesto toga.
        </p>
        {deleteError && <p className="alert" role="alert">{deleteError}</p>}
        <button type="button" className="small-btn" onClick={remove} disabled={deleting} aria-busy={deleting}>
          {deleting ? "Brišem…" : "Obriši vozilo"}
        </button>
      </section>
    </>
  );
}

const EMPTY: VanDetails = {
  name: "",
  brand: null,
  category: "passenger",
  cargoM3: 0,
  payloadKg: 0,
  year: new Date().getFullYear(),
  seats: 9,
  fuel: "Dizel",
  gearbox: "Manuelni",
  engine: "",
  license: "B",
  location: "",
  description: "",
  luggage: 0,
  powerHp: 0,
  features: [],
};

function DetailsForm({ van, onSaved }: { van?: OwnerVan; onSaved: (v: OwnerVan) => void }) {
  const [d, setD] = useState<VanDetails>(van ? pick(van) : EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof VanDetails>(k: K, v: VanDetails[K]) => setD((x) => ({ ...x, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    const r = vanDetailsSchema.safeParse(d);
    if (!r.success) {
      setErrors(Object.fromEntries(r.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const saved = await adminApi<OwnerVan>(van ? `/vans/${van.id}` : "/vans", { method: van ? "PUT" : "POST", json: r.data });
      onSaved(saved);
      setMsg({ ok: true, text: van ? "Sačuvano." : "Vozilo je dodano. Sada dodajte fotografije i cijene." });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? Object.values(err.fields)[0] ?? err.message : "Nije sačuvano." });
    } finally {
      setBusy(false);
    }
  }

  const field = (k: keyof VanDetails, label: string, input: React.ReactNode) => (
    <label className="field" data-invalid={Boolean(errors[k])}>
      {label}
      {input}
      {errors[k] && <span className="field-error">{errors[k]}</span>}
    </label>
  );
  const int = (v: string) => (v === "" ? 0 : Number(v.replace(/\D/g, "")));
  const cargo = d.category === "cargo";
  const moto = d.category === "moto";
  // A motorbike has a rider and a passenger, category A, and no suitcases or air conditioning.
  const pickCategory = (category: VanDetails["category"]) =>
    setD((x) => {
      const toMoto = category === "moto" && x.category !== "moto";
      const fromMoto = category !== "moto" && x.category === "moto";
      const allowed = featuresFor(category).map(([id]) => id as FeatureId);
      return {
        ...x,
        category,
        seats: toMoto ? 2 : fromMoto ? 5 : x.seats,
        license: toMoto ? "A" : fromMoto ? "B" : x.license,
        luggage: toMoto ? 0 : x.luggage,
        features: x.features.filter((f) => allowed.includes(f)),
      };
    });

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <fieldset className="filter-group">
        <legend>Vrsta vozila</legend>
        <div className="seg">
          <button type="button" aria-pressed={d.category === "passenger"} onClick={() => pickCategory("passenger")}>Putnički kombi</button>
          <button type="button" aria-pressed={cargo} onClick={() => pickCategory("cargo")}>Teretni (prevoz stvari)</button>
          <button type="button" aria-pressed={d.category === "car"} onClick={() => pickCategory("car")}>Automobil</button>
          <button type="button" aria-pressed={d.category === "moto"} onClick={() => pickCategory("moto")}>Motor ili skuter</button>
        </div>
      </fieldset>
      <div className="fields">
        {field(
          "brand",
          "Marka",
          <div className="brand-pick">
            <BrandLogo brand={d.brand} size={28} />
            <select value={d.brand ?? ""} onChange={(e) => set("brand", (e.target.value || null) as BrandId | null)}>
              <option value="">Odaberite marku</option>
              {BRANDS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </div>,
        )}
        {field(
          "name",
          "Naziv (marka i model)",
          <input
            value={d.name}
            placeholder="npr. Toyota Proace Verso 8+1"
            onChange={(e) => {
              set("name", e.target.value);
              // Fill in the make from the name while none is picked.
              const guess = guessBrand(e.target.value);
              if (guess && !d.brand) set("brand", guess);
            }}
          />,
        )}
        {field("location", "Grad", <input value={d.location} placeholder="npr. Sarajevo" onChange={(e) => set("location", e.target.value)} />)}
        {field("year", "Godište", <input inputMode="numeric" value={d.year || ""} onChange={(e) => set("year", int(e.target.value))} />)}
        {field("seats", "Broj sjedišta (s vozačem)", <input inputMode="numeric" value={d.seats || ""} onChange={(e) => set("seats", int(e.target.value))} />)}
        {field(
          "fuel",
          "Gorivo",
          <select value={d.fuel} onChange={(e) => set("fuel", e.target.value as VanDetails["fuel"])}>
            {FUELS.map((f) => <option key={f}>{f}</option>)}
          </select>,
        )}
        {field(
          "gearbox",
          "Mjenjač",
          <select value={d.gearbox} onChange={(e) => set("gearbox", e.target.value as VanDetails["gearbox"])}>
            {GEARBOXES.map((g) => <option key={g}>{g}</option>)}
          </select>,
        )}
        {field("engine", moto ? "Kubikaža / motor (neobavezno)" : "Motor (neobavezno)", <input value={d.engine} placeholder={moto ? "npr. 650 ccm" : "npr. 2.0 D-4D"} onChange={(e) => set("engine", e.target.value)} />)}
        {field("license", "Vozačka kategorija", <input value={d.license} onChange={(e) => set("license", e.target.value)} />)}
        {cargo ? (
          <>
            {field("cargoM3", "Tovarni prostor (m³)", <CargoInput value={d.cargoM3} onChange={(n) => set("cargoM3", n)} />)}
            {field("payloadKg", "Nosivost (kg)", <input inputMode="numeric" value={d.payloadKg || ""} placeholder="npr. 1200" onChange={(e) => set("payloadKg", int(e.target.value))} />)}
          </>
        ) : moto ? null : (
          field("luggage", "Velikih kofera (sa svim putnicima)", <input inputMode="numeric" value={d.luggage} onChange={(e) => set("luggage", int(e.target.value))} />)
        )}
        {field("powerHp", "Snaga motora (KS, neobavezno)", <input inputMode="numeric" value={d.powerHp || ""} placeholder="npr. 150" onChange={(e) => set("powerHp", int(e.target.value))} />)}
      </div>
      <fieldset className="feature-picks">
        <legend>Oprema (kupci filtriraju po ovome)</legend>
        {featuresFor(d.category).map(([id, label]) => (
          <label key={id} className="check">
            <input
              type="checkbox"
              checked={d.features.includes(id)}
              onChange={(e) =>
                set("features", e.target.checked ? [...d.features, id] : d.features.filter((f: FeatureId) => f !== id))
              }
            />
            {label}
          </label>
        ))}
      </fieldset>
      {field(
        "description",
        moto ? "Opis (oprema, kaciga, napomene)" : "Opis (oprema, prtljag, napomene)",
        <textarea rows={4} value={d.description} onChange={(e) => set("description", e.target.value)} />,
      )}
      {msg && <p className={msg.ok ? "ok-box" : "alert"} role="status">{msg.text}</p>}
      <button className="btn-dark" type="submit" disabled={busy} style={{ alignSelf: "flex-start" }}>
        {busy ? "Spremam…" : van ? "Sačuvaj podatke" : "Dodaj vozilo"}
      </button>
    </form>
  );
}

function pick(v: OwnerVan): VanDetails {
  const { name, year, seats, fuel, gearbox, engine, license, location, description, luggage, powerHp, features } = v;
  const category = v.category ?? "passenger";
  return { name, brand: v.brand ?? guessBrand(name), category, cargoM3: v.cargoM3 ?? 0, payloadKg: v.payloadKg ?? 0, year, seats, fuel, gearbox, engine, license, location, description, luggage, powerHp, features };
}

/** Cubic metres with one decimal; accepts "12,5" as well as "12.5". */
function CargoInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(value ? String(value).replace(".", ",") : "");
  return (
    <input
      inputMode="decimal"
      value={text}
      placeholder="npr. 12,5"
      onChange={(e) => {
        const t = e.target.value.replace(/[^\d,.]/g, "").slice(0, 6);
        setText(t);
        const n = Number(t.replace(",", "."));
        onChange(Number.isFinite(n) ? Math.round(n * 10) / 10 : 0);
      }}
    />
  );
}
