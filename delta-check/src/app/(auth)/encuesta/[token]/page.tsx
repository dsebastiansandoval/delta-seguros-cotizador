import { getSurveyFormData } from "@/actions/kpi-survey.actions";
import { KpiSurveyForm } from "@/components/kpi/KpiSurveyForm";

/**
 * Encuesta mensual de KPIs — link personal de un solo uso, sin sesión
 * (`/encuesta` está en `PUBLIC_PATHS` de `src/proxy.ts`). Ver
 * KPIS-REMUNERACION-VARIABLE.md §3-4, Fase 2.
 */
export default async function EncuestaPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const data = await getSurveyFormData(token);

  if (!data) {
    return (
      <main className="mx-auto max-w-lg p-8">
        <h1 className="text-xl font-bold tracking-tight">Link no disponible</h1>
        <p className="mt-2 text-sm text-muted">
          Ese link venció o ya se usó. Escribinos a <a href="mailto:info@deltaseguros.com.ec" className="text-link hover:underline">info@deltaseguros.com.ec</a> y te enviamos uno nuevo.
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl p-8">
      <header className="mb-6">
        <h1 className="text-xl font-bold tracking-tight">Encuesta mensual — Delta Seguros</h1>
        <p className="mt-1 text-sm text-muted">Hola {data.freelanceName}, calificá de 1 a 10 (o &quot;No aplica&quot;) la atención de cada colaborador.</p>
        {data.alreadyResponded && <p className="mt-1 text-xs text-muted">Ya registramos una respuesta tuya este mes — podés volver a enviarla para actualizarla.</p>}
      </header>
      {data.blocks.length === 0 ? (
        <p className="text-sm text-muted">No tenés colaboradores asignados este mes.</p>
      ) : (
        <KpiSurveyForm token={token} blocks={data.blocks} />
      )}
    </main>
  );
}
