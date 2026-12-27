/** Portal procedures the checker supports. Values are the option values in the portal's two lists. */
export const PROCEDURES = [
  {
    label: 'OBTENCIÓN DE COPIA DE REQUERIMIENTO, TRÁMITE DE AUDIENCIA O RESOLUCIÓN',
    listId: 'tramiteGrupo[0]', // Trámites oficinas de extranjería
    value: '4143',
    // Requests saved before this option replaced the previous immigration procedure.
    previousLabels: ['PRESENTACIÓN DE DOCUMENTOS'],
  },
  {
    label: 'POLICÍA–TOMA DE HUELLAS',
    listId: 'tramiteGrupo[1]', // Trámites Policía Nacional
    value: '4010',
    previousLabels: [],
  },
] as const;

export type Procedure = (typeof PROCEDURES)[number];

export function findProcedure(label: string) {
  return PROCEDURES.find((procedure) => (
    procedure.label === label || (procedure.previousLabels as readonly string[]).includes(label)
  ));
}
