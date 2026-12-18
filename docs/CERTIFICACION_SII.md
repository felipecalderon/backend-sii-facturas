# Certificación DTE ante el SII (Chile) — Plan de Hitos y Roadmap

## 1. Contexto Normativo y Realidad del Proceso

El Servicio de Impuestos Internos (SII) estructura la certificación de Facturación Electrónica en etapas secuenciales y obligatorias.

> [!IMPORTANT]
> **Diferencia Crítica: Facturación Electrónica vs. Boleta Electrónica**
>
> Las **Boletas Electrónicas (DTE 39 y 41)** NO forman parte de la certificación de Facturación Electrónica ni deben implementarse antes de las Notas de Crédito/Débito por las siguientes razones normativas y técnicas:
>
> 1. **Procesos de Certificación Separados:** La postulación y set de pruebas de Boleta Electrónica es un trámite completamente independiente en el portal del SII.
> 2. **Esquema XML Distinto:** La boleta no utiliza el contenedor `<EnvioDTE>`, sino `<EnvioBOLETA>` con el esquema `EnvioBOLETA_v11.xsd` y reglas de carátula propias.
> 3. **Endpoints y Reportes Propios:** Exige transmisión vía Web Service dedicado de boletas y el envío diario obligatorio del **RCOF** (Resumen de Consumo de Folios).
> 4. **Prerrequisito Obligatorio del Set Básico de Facturación:** Para aprobar la certificación de Factura Electrónica (DTE 33), el SII exige **obligatoriamente** emitir Notas de Crédito (DTE 61) y Notas de Débito (DTE 56) que anulen o corrijan las facturas del set. Postergar las Notas de Crédito/Débito bloquea de raíz la certificación de facturación.

---

## 2. Estado Actual y Plan de Hitos

```mermaid
flowchart TD
    C1["Facturas 33 y 34 aceptadas en certificación"] --> C2["Notas 61 aceptadas y 56 validado localmente"]
    C2 --> C3["Hito C3: Muestras Impresas (PDF con PDF417)"]
    C3 --> C4["Hito C4: Intercambio entre Contribuyentes<br/>(RespuestaDTE y ReciboItem)"]
    C4 --> C5["Hito C5: Certificación y Paso a Producción"]

    subgraph Track Separado
        B1["Hito B1: Boleta Electrónica (39/41)<br/>Sobre EnvioBOLETA y RCOF"]
    end
    C5 -.-> B1
```

---

## 3. Detalle de Hitos
## 3. Detalle de hitos

### Hito C1 — Facturas electrónicas 33 y 34

El SII aceptó en certificación la factura afecta 33/93 y la exenta 34/51. La carátula de certificación usa `nroResol=0` y la fecha de resolución configurada para el emisor. No se debe reemplazar esa fecha por la de emisión ni por la de autorización del CAF.

### Hito C2 — Anulación total por notas electrónicas

| Factura aceptada | Nota de crédito aceptada | Track ID del 61 | Próxima prueba individual |
| --- | --- | --- | --- |
| 33/93 | 61/85 | `0266285816` | 56 contra 61/85, neto $10.000, IVA $1.900, total $11.900 |
| 34/51 | 61/86 | `0266287286` | 56 contra 61/86, exento y total $10.000, sin IVA |

Los dos 61 ya se emitieron. El 56 está validado localmente con datos sintéticos y queda pendiente de emisión en certificación.

#### Reglas y alcance

Según el [formato DTE del SII, pág. 43](https://www.sii.cl/factura_electronica/factura_mercado/formato_dte_201911.pdf#page=43), la anulación total mediante 56 usa una única referencia tributaria al 61. El XML contiene `NroLinRef=1`, `TpoDocRef=61`, el folio y la fecha de emisión efectiva del crédito, `CodRef=1` y `RazonRef=Anulación total de nota de crédito`. La factura permanece en la referencia propia del 61. El [SII indica el plazo](https://www.sii.cl/preguntas_frecuentes/factura_electronica/001_003_2167.htm) del mismo período tributario o el siguiente. El motor controla las fechas del 56 en `America/Santiago`. Para notas de diciembre de 2026 el último mes admisible es enero de 2027. Si el plazo venció, no cambiar las fechas ni los XML.

El motor exige un 61 aceptado, con Track ID y XML individual y sobre verificables. Lee del documento firmado emisor, receptor, detalle, cantidades, descuentos e impuestos. Verifica firmas, digests, XSD y FRMT, y contrasta las sumas con las del documento. Admite líneas afectas, exentas y mixtas del motor en CLP. Si el documento tiene impuestos adicionales, descuentos globales u otros importes que no puede reproducir, la operación se bloquea. El cliente no suministra valores fiscales.

#### Estado fiscal y efecto comercial

Cada DTE conserva su estado fiscal y su Track ID. La aplicación calcula `estadoComercialFactura` al leer la cadena, sin reescribir la factura ni la nota original. `ACTIVE` describe el efecto económico interno de esta cadena de anulaciones totales. No constituye una declaración del SII sobre vigencia legal, cobro, cesión ni rectificación de libros.

| Situación | Consulta de la factura | Consulta del 61 | Estado comercial de la factura |
| --- | --- | --- | --- |
| 61 pendiente o rechazado | PENDING o REJECTED | No se permite emitir 56 | ACTIVE |
| 61 aceptado sin 56 | CANCELLED | Sin solicitud de anulación del 61 | CANCELLED |
| 56 pendiente, incierto o rechazado | CANCELLED | PENDING o REJECTED | CANCELLED |
| 56 aceptado | REVERSED | CANCELLED | ACTIVE |

La colección `invoice_cancellations` vincula cada origen por tenant, ambiente, tipo y folio con la clave de la nota emitida. Se requieren los índices únicos de origen y de tenant con clave. El bloqueo usa una inserción única y transiciones condicionales. El sobre se guarda en `READY` antes del POST. Al entrar en `SENDING` se exige conciliación hasta guardar la respuesta y el Track ID. Ante interrupción, timeout, `UNKNOWN`, `UNCERTAIN` o `requiereRevision=true`, detener la emisión y revisar el historial. Repetir la misma solicitud devuelve el resultado existente y no retransmite. Una clave diferente para la misma anulación genera conflicto. No hay desbloqueo automático ni una segunda anulación de la factura tras `REVERSED`.

#### Prueba posterior de los folios 85 y 86

**Cada POST nuevo de anulación asigna un folio y transmite al SII.** Hacer estas pruebas solo con autorización de emisión y una a la vez. En todas las llamadas usar `x-tenant-id: tenant-77058146-K`.

1. Configurar `SII_ENVIRONMENT=CERTIFICATION`, confirmar el certificado activo y la resolución, y ejecutar sin watch. Solicitar CAF de **Nota de Débito Electrónica (56)** en certificación. Si no está registrado, importarlo con `POST /cafs` como multipart, campo `file`. Comprobar `GET /folios/status?tipoDte=56`. Se necesitan dos folios para ambos casos, uno para cada nota. Nunca reutilizar el CAF 61.
2. Consultar `GET /invoices/85/status/advanced?tipoDte=61` y después hacer lo mismo para 86 cuando corresponda. Comprobar `DOK`, `RECIBIDO=SI` y el Track ID de la tabla. En `GET /invoices/85/cancellation?tipoDte=61&environment=CERTIFICATION` se espera 404 si todavía no existe solicitud. Si hay una operación, conciliarla antes de continuar.
3. Para el 85 usar la siguiente solicitud. El folio de la URL es el del crédito. El cuerpo es un objeto vacío.

```http
POST /invoices/85/cancel?tipoDte=61&environment=CERTIFICATION
x-tenant-id: tenant-77058146-K
Idempotency-Key: cert-nd56-61-85-001
Content-Type: application/json

{}
```

4. Esperar HTTP 202 y guardar `notaDebito.folio` y `notaDebito.trackId`. HTTP 200 con `isDuplicate=true` identifica una solicitud previa. Si falta Track ID, detenerse. Consultar `GET /invoices/{folio56}/status?tipoDte=56` hasta que el SII procese el envío. Verificar un aceptado, cero rechazados y cero reparos. Confirmar `DOK`, `RECIBIDO=SI` y el mismo Track ID en `GET /invoices/{folio56}/status/advanced?tipoDte=56`. Si el SII omite ceros iniciales, comparar el valor numérico y conservar la cadena original.
5. Verificar `GET /invoices/85/cancellation?tipoDte=61&environment=CERTIFICATION` y `GET /invoices/93/cancellation?tipoDte=33&environment=CERTIFICATION`. Revisar la cadena y los estados de la tabla.
6. Solo tras confirmar el primer caso, repetir los controles del 86. Usar `POST /invoices/86/cancel?tipoDte=61&environment=CERTIFICATION`, clave `cert-nd56-61-86-001` y cuerpo `{}`. Consultar el nuevo folio 56 y luego las rutas de anulación de 61/86 y 34/51. Nunca usar 93 o 51 como folio de origen del 56.

Para nuevas facturas, el contrato de `POST /invoices/{folio}/cancel?tipoDte=33&environment=CERTIFICATION` o tipo 34 sigue requiriendo `{"razonRef":"Anulación total de la factura"}`. Este POST emite un 61.

#### Pendientes del set de certificación

Las pruebas individuales no acreditan la aprobación del set. Revisar las instrucciones asignadas al contribuyente antes de generar casos. Quedan pendientes el identificador de caso mediante referencia administrativa `SET` y `RazonRef=CASO ...` cuando se solicite, la numeración de referencias, las correcciones de montos con `CodRef=3`, las de texto que correspondan al 61 y la agrupación y recuento de documentos en los sobres del set. No inventar casos, glosas ni montos. El [XSD de DTE](schemas-sii/DTE_v10.xsd) admite varias referencias, pero el flujo individual actual genera solo la referencia fiscal de anulación.

---

### Hito C3: Generación de Muestras Impresas (PDF con Timbre PDF417) [COMPLETADO]

- **Estado:** Implementado.
- **Alcance:**
  1. Renderizado de documento PDF según estándar gráfico del SII (tamaño Carta, caja fiscal roja con folio, datos emisor/receptor, tabla de ítems, totales y acuse de recibo Ley 19.983).
  2. Generación del código de barras bidimensional PDF417 normativo oficial con `bwip-js` (Byte Compaction Mode, ECL 5, 3:1 aspect ratio, quiet zone >= 0.25") codificando el fragmento `<TED>...</TED>`.
  3. Endpoint `GET /invoices/:folio/pdf` con streaming binario y cabecera `application/pdf`.
- **Criterio de Éxito:** Generación de PDF legible que pasa la validación visual y de lector óptico exigida por el SII para las muestras impresas.

---

### Hito C4: Intercambio entre Contribuyentes y Acuse de Recibo

- **Estado:** Aplazado según requerimiento del usuario.
- **Alcance:**
  1. Envío automático o manual del XML firmado al correo de intercambio del receptor.
  2. Endpoint para recepción de XMLs de proveedores.
  3. Generación y firma de `RespuestaDTE` (aceptación/rechazo técnico) y `ReciboItem` (acuse de recibo comercial).
- **Criterio de Éxito:** Aprobación de la prueba de intercambio de correos con el SII.

---

### Hito C5 (Track Separado): Boletas Electrónicas (DTE 39 / 41)

- **Estado:** Fuera del alcance de la certificación de facturación actual.
- **Requisitos Técnicos:**
  1. Implementación de builder de sobre `<EnvioBOLETA>` y validación con `EnvioBOLETA_v11.xsd`.
  2. Módulo de generación de Resumen Diario de Boletas (`ConsumoFolios` / RCOF).
  3. Integración con endpoints específicos del SII para boletas (`POST /boleta.electronica.envio`).
