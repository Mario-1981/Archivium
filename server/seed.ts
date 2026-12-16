import crypto from 'node:crypto';
import type { DbAdapter } from './db/adapter.ts';

export async function seedInitialWorkspaceData(db: DbAdapter, adminUserId: number): Promise<void> {
  const existingDocs = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM documents');
  if (existingDocs && existingDocs.count > 0) return;

  // Default App Settings
  const defaultSettings: Array<[string, string]> = [
    ['ai_enabled', 'true'],
    ['ai_auto_verify_ocr', 'true'],
    ['ai_auto_categorize', 'true'],
    ['ai_auto_calendar', 'true'],
    ['ai_auto_embed', 'true'],
    ['ai_prefer_provider', 'auto'],
    ['ocr_language', 'deu+eng'],
    ['openai_llm_model', process.env.OPENAI_LLM_MODEL || 'gpt-4o-mini'],
    ['openai_embedding_model', process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small'],
  ];
  for (const [key, value] of defaultSettings) {
    const exists = await db.get('SELECT key FROM app_settings WHERE key = ?', [key]);
    if (!exists) {
      await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [key, value]);
    }
  }

  // Groups (berechtigungsbasiert ohne starre Basisrollen)
  const groups = [
    {
      name: 'Administratoren',
      description: 'Vollständige System-, Benutzer-, Gruppen-, Dokumenten- und Kalenderverwaltung.',
      perms: [
        'documents.read',
        'documents.read_all',
        'documents.write',
        'documents.delete',
        'documents.share',
        'documents.assign',
        'documents.manage_all',
        'calendar.read',
        'calendar.write',
        'users.manage',
        'groups.manage',
        'ai.manage',
        'settings.manage',
      ],
    },
    {
      name: 'Geschäftsführung',
      description: 'Vollzugriff auf Verträge, Steuerunterlagen und Fristen im gesamten Archiv.',
      perms: [
        'documents.read',
        'documents.read_all',
        'documents.write',
        'documents.delete',
        'documents.share',
        'documents.assign',
        'documents.manage_all',
        'calendar.read',
        'calendar.write',
      ],
    },
    {
      name: 'Buchhaltung',
      description: 'Sieht alle Dokumente im Archiv (Rechnungen, Steuerbescheide, Zahlungsfristen und Belegprüfung).',
      perms: [
        'documents.read',
        'documents.read_all',
        'documents.write',
        'documents.share',
        'calendar.read',
        'calendar.write',
      ],
    },
    {
      name: 'Verwaltung & Archiv',
      description: 'Eigene und freigegebene Dokumente verwalten, digitalisieren und teilen.',
      perms: [
        'documents.read',
        'documents.write',
        'documents.share',
        'calendar.read',
        'calendar.write',
      ],
    },
    {
      name: 'Mitarbeiter',
      description: 'Standardgruppe: sieht nur eigene und explizit freigegebene Dokumente.',
      perms: ['documents.read', 'documents.write', 'calendar.read', 'calendar.write'],
    },
  ];
  const groupIds: Record<string, number> = {};
  for (const g of groups) {
    const existing = await db.get<{ id: number }>('SELECT id FROM user_groups WHERE name = ?', [g.name]);
    if (existing) {
      groupIds[g.name] = existing.id;
    } else {
      const res = await db.run(
        'INSERT INTO user_groups (name, description, permissions_json) VALUES (?, ?, ?)',
        [g.name, g.description, JSON.stringify(g.perms)]
      );
      groupIds[g.name] = res.lastInsertRowid;
    }
  }

  await db.run(
    'INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)',
    [groupIds['Administratoren'], adminUserId]
  );

  // Correspondents
  const correspondentNames = [
    'Stadtwerke München GmbH',
    'Finanzamt München',
    'Allianz Versicherungs-AG',
    'Hetzner Online GmbH',
    'Kanzlei Weber & Partner',
  ];
  const corrIds: Record<string, number> = {};
  for (const name of correspondentNames) {
    const existing = await db.get<{ id: number }>('SELECT id FROM correspondents WHERE name = ?', [name]);
    if (existing) {
      corrIds[name] = existing.id;
    } else {
      const r = await db.run('INSERT INTO correspondents (name) VALUES (?)', [name]);
      corrIds[name] = r.lastInsertRowid;
    }
  }

  // Document Types
  const typeNames = ['Rechnung', 'Vertrag', 'Steuerbescheid', 'Versicherung', 'Korrespondenz'];
  const typeIds: Record<string, number> = {};
  for (const name of typeNames) {
    const existing = await db.get<{ id: number }>('SELECT id FROM document_types WHERE name = ?', [name]);
    if (existing) {
      typeIds[name] = existing.id;
    } else {
      const r = await db.run("INSERT INTO document_types (name, description) VALUES (?, '')", [name]);
      typeIds[name] = r.lastInsertRowid;
    }
  }

  // Tags
  const tagDefs = [
    ['Steuerrelevant', '#0f766e'],
    ['Zahlungsfrist', '#d97706'],
    ['Wiedervorlage', '#2563eb'],
    ['Infrastruktur', '#475569'],
    ['Vertraulich', '#dc2626'],
  ];
  const tagIds: Record<string, number> = {};
  for (const [name, color] of tagDefs) {
    const existing = await db.get<{ id: number }>('SELECT id FROM tags WHERE name = ?', [name]);
    if (existing) {
      tagIds[name] = existing.id;
    } else {
      const r = await db.run('INSERT INTO tags (name, color) VALUES (?, ?)', [name, color]);
      tagIds[name] = r.lastInsertRowid;
    }
  }

  const now = new Date();
  const plusDays = (days: number) => {
    const d = new Date(now.getTime() + days * 86400000);
    return d.toISOString().slice(0, 10);
  };

  // Sample realistic German archival documents
  const sampleDocs = [
    {
      asn: 'ASN-0001',
      title: 'Server-Hosting & Backup-Cluster Rechnung November 2026',
      filename: 'Hetzner_Rechnung_2026_11.pdf',
      correspondent: 'Hetzner Online GmbH',
      type: 'Rechnung',
      tags: ['Infrastruktur', 'Zahlungsfrist', 'Steuerrelevant'],
      docDate: plusDays(-6),
      ocrRaw:
        'Hetzner 0nline GmbH · Industriestr. 25 · 91710 Gunzenhausen\nRechnungsnummer: R-2026-884120\nLeistungszeitraum: 01.11.2026 - 30.11.2026\nPosition 1: Dedicated Root Server AX102 (NVMe RAID) — 114,00 EUR\nPosition 2: Storage Box BX31 (5 TB Backup) — 11,90 EUR\nGesamtbetrag inkl. 19% MwSt.: 149,82 EUR\nBitte überweisen Sie den Betrag bis zum ' +
        plusDays(8) +
        ' auf unser Geschäftskonto.',
      ocrVerified:
        'Hetzner Online GmbH · Industriestr. 25 · 91710 Gunzenhausen\nRechnungsnummer: R-2026-884120\nLeistungszeitraum: 01.11.2026 – 30.11.2026\nPosition 1: Dedicated Root Server AX102 (NVMe RAID) — 114,00 EUR\nPosition 2: Storage Box BX31 (5 TB Backup) — 11,90 EUR\nGesamtbetrag inkl. 19 % MwSt.: 149,82 EUR\nBitte überweisen Sie den Betrag bis zum ' +
        plusDays(8) +
        ' auf unser Geschäftskonto.',
      ocrStatus: 'ai_verified',
      ocrNotes: 'OCR-Zeichenfehler korrigiert ("0nline" -> "Online", Gedankenstrich normalisiert). Beträge und Rechnungsnummer verifiziert.',
      confidence: 98,
      summary: 'Monatliche Hosting-Rechnung über 149,82 EUR brutto für Root Server AX102 und Storage Box BX31 mit Zahlungsziel in 8 Tagen.',
      groupShare: 'Buchhaltung',
      calendar: {
        title: 'Zahlungsfrist: Hetzner Rechnung R-2026-884120 (149,82 €)',
        date: plusDays(8),
        time: '12:00',
        category: 'Zahlungsfrist',
        description: 'Überweisung für Root Server AX102 & Storage Box BX31 fällig.',
        status: 'confirmed',
      },
    },
    {
      asn: 'ASN-0002',
      title: 'Büromietvertrag & Nebenkostenanpassung 2027',
      filename: 'Mietvertrag_Nachtrag_2027.pdf',
      correspondent: 'Kanzlei Weber & Partner',
      type: 'Vertrag',
      tags: ['Vertraulich', 'Wiedervorlage'],
      docDate: plusDays(-14),
      ocrRaw:
        'Kanzlei Weber & Partner · Vertragsmanagement\nNachtrag Nr. 2 zum Gewerbemietvertrag Maximilianstraße 18\nDie ordentliche Kündigungsfrist beträgt 3 Monate zum Quartalsende.\nSpätester Eingang einer Kündigung für das erste Halbjahr ist der ' +
        plusDays(19) +
        '.\nDie angepasste Betriebskostenvorauszahlung gilt ab 01.01.2027 in Höhe von 420,00 EUR monatlich.',
      ocrVerified:
        'Kanzlei Weber & Partner · Vertragsmanagement\nNachtrag Nr. 2 zum Gewerbemietvertrag Maximilianstraße 18\nDie ordentliche Kündigungsfrist beträgt 3 Monate zum Quartalsende.\nSpätester Eingang einer Kündigung für das erste Halbjahr ist der ' +
        plusDays(19) +
        '.\nDie angepasste Betriebskostenvorauszahlung gilt ab 01.01.2027 in Höhe von 420,00 EUR monatlich.',
      ocrStatus: 'ai_verified',
      ocrNotes: 'Vollständige Texterkennung bestätigt, keine fehlerhaften Zeichen gefunden.',
      confidence: 99,
      summary: 'Vertragsnachtrag zum Gewerbemietvertrag mit neuer Betriebskostenvorauszahlung (420 EUR/Monat) und Kündigungsstichtag.',
      groupShare: 'Geschäftsführung',
      calendar: {
        title: 'Kündigungsfrist Gewerbemietvertrag Maximilianstr. 18',
        date: plusDays(19),
        time: '17:00',
        category: 'Kündigungsfrist',
        description: 'Spätester fristgerechter Zugang einer Kündigung laut Nachtrag Nr. 2.',
        status: 'pending_review',
      },
    },
    {
      asn: 'ASN-0003',
      title: 'Umsatzsteuer-Vorauszahlung Bescheid Q4',
      filename: 'Finanzamt_USt_Bescheid_Q4.pdf',
      correspondent: 'Finanzamt München',
      type: 'Steuerbescheid',
      tags: ['Steuerrelevant', 'Zahlungsfrist', 'Vertraulich'],
      docDate: plusDays(-4),
      ocrRaw:
        'Finanzamt München · Steuernummer 143/215/80412\nBescheid über die Umsatzsteuer-Vorauszahlung\nFestgesetzte Vorauszahlung: 2.840,00 EUR\nFälligkeitstermin: ' +
        plusDays(11) +
        '\nRechtsbehelfsbelehrung: Einspruch ist innerhalb eines Monats nach Bekanntgabe einzulegen.',
      ocrVerified:
        'Finanzamt München · Steuernummer 143/215/80412\nBescheid über die Umsatzsteuer-Vorauszahlung\nFestgesetzte Vorauszahlung: 2.840,00 EUR\nFälligkeitstermin: ' +
        plusDays(11) +
        '\nRechtsbehelfsbelehrung: Einspruch ist innerhalb eines Monats nach Bekanntgabe einzulegen.',
      ocrStatus: 'ai_verified',
      ocrNotes: 'Steuernummer und Betrag (2.840,00 EUR) konsistent geprüft.',
      confidence: 97,
      summary: 'Umsatzsteuer-Vorauszahlungsbescheid über 2.840,00 EUR vom Finanzamt München mit einmonatiger Einspruchsfrist.',
      groupShare: 'Buchhaltung',
      calendar: {
        title: 'Fälligkeit Umsatzsteuer-Vorauszahlung (2.840,00 €)',
        date: plusDays(11),
        time: '10:00',
        category: 'Behördenfrist',
        description: 'Steuernummer 143/215/80412 · Finanzamt München.',
        status: 'pending_review',
      },
    },
    {
      asn: 'ASN-0004',
      title: 'Betriebshaftpflicht & Cyber-Versicherung Police 2027',
      filename: 'Allianz_Cyber_Police_2027.pdf',
      correspondent: 'Allianz Versicherungs-AG',
      type: 'Versicherung',
      tags: ['Wiedervorlage', 'Steuerrelevant'],
      docDate: plusDays(-2),
      ocrRaw:
        'Allianz Versicherungs-AG · Versicherungsschein Nr. BH-9920418\nDeckungssumme Betriebshaftpflicht: 5.000.000 EUR\nBaustein Cyber-Schutz & Datenwiederherstellung: 500.000 EUR\nJahresbeitrag: 1.180,00 EUR\nNächster Überprüfungstermin für Risikobewertung: ' +
        plusDays(25) +
        ' um 14:30 Uhr.',
      ocrVerified: '',
      ocrStatus: 'extracted',
      ocrNotes: 'Noch nicht durch KI-OCR-Prüfung verifiziert.',
      confidence: 91,
      summary: 'Versicherungsschein für Betriebshaftpflicht (5 Mio. EUR) und Cyber-Baustein inkl. geplanter Risiko-Überprüfung.',
      groupShare: 'Verwaltung & Archiv',
      calendar: {
        title: 'Allianz Risiko-Überprüfung Cyber-Police',
        date: plusDays(25),
        time: '14:30',
        category: 'Termin',
        description: 'Jährliches Abstimmungsgespräch zur Cyber-Versicherung BH-9920418.',
        status: 'confirmed',
      },
    },
  ];

  for (const item of sampleDocs) {
    const checksum = crypto.createHash('sha256').update(item.ocrRaw).digest('hex').slice(0, 16);
    const res = await db.run(
      `INSERT INTO documents (
        archive_serial_number, title, original_filename, mime_type, file_size, checksum,
        owner_id, correspondent_id, document_type_id, document_date,
        ocr_raw_text, ocr_verified_text, ocr_status, ocr_verification_notes, ocr_confidence,
        ai_summary, ai_categorized
      ) VALUES (?, ?, ?, 'application/pdf', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        item.asn,
        item.title,
        item.filename,
        Buffer.byteLength(item.ocrRaw, 'utf8') * 42,
        checksum,
        adminUserId,
        corrIds[item.correspondent],
        typeIds[item.type],
        item.docDate,
        item.ocrRaw,
        item.ocrVerified,
        item.ocrStatus,
        item.ocrNotes,
        item.confidence,
        item.summary,
      ]
    );
    const docId = res.lastInsertRowid;

    for (const tName of item.tags) {
      if (tagIds[tName]) {
        await db.run('INSERT OR IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)', [
          docId,
          tagIds[tName],
        ]);
      }
    }

    if (item.groupShare && groupIds[item.groupShare]) {
      await db.run(
        `INSERT OR IGNORE INTO document_permissions (
          document_id, principal_type, principal_id, access_level, can_read, can_write, can_delete
        ) VALUES (?, 'group', ?, 'write', 1, 1, 0)`,
        [docId, groupIds[item.groupShare]]
      );
    }

    if (item.calendar) {
      await db.run(
        `INSERT INTO calendar_events (
          document_id, owner_id, title, description, event_date, event_time,
          category, ai_extracted, status, reminder_days
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 3)`,
        [
          docId,
          adminUserId,
          item.calendar.title,
          item.calendar.description,
          item.calendar.date,
          item.calendar.time,
          item.calendar.category,
          item.calendar.status,
        ]
      );
    }

    // Seed completed pipeline history for realistic async job log
    await db.run(
      `INSERT INTO async_jobs (document_id, job_type, status, attempts, payload_json, result_summary, error_message, duration_ms, started_at, completed_at)
       VALUES (?, 'ocr_extract', 'completed', 1, '{}', ?, '', 380, datetime('now', '-2 hours'), datetime('now', '-2 hours'))`,
      [docId, `OCR extrahiert (${item.ocrRaw.length} Zeichen, ${item.confidence}% Konfidenz)`]
    );
    if (item.ocrStatus === 'ai_verified') {
      await db.run(
        `INSERT INTO async_jobs (document_id, job_type, status, attempts, payload_json, result_summary, error_message, duration_ms, started_at, completed_at)
         VALUES (?, 'ai_ocr_verify', 'completed', 1, '{}', ?, '', 640, datetime('now', '-2 hours'), datetime('now', '-2 hours'))`,
        [docId, item.ocrNotes]
      );
    }
  }
}
