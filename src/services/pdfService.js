const PDFDocument = require('pdfkit');

function render(build, options = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, ...options });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    build(doc);
    doc.end();
  });
}

function dateTimeString(value) {
  if (!value) return '';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    const pad = (part) => String(part).padStart(2, '0');
    return (
      `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())} ` +
      `${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`
    );
  }
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text)) return text.slice(0, 19);
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text.slice(0, 19).replace('T', ' ');
  return text;
}

function qrSheet(items, generatedAt) {
  return render((doc) => {
    items.forEach((item, index) => {
      if (index > 0) doc.addPage();

      doc.fontSize(18).text(item.name);
      if (item.branch) doc.moveDown(0.2).fontSize(11).fillColor('#555').text(`Branch: ${item.branch}`);
      doc.moveDown(0.5).fontSize(9).fillColor('#333').text(item.url, { link: item.url, underline: true });

      const base64 = String(item.image || '').split(',').pop();
      if (base64) {
        doc.moveDown(1);
        doc.image(Buffer.from(base64, 'base64'), { fit: [320, 320], align: 'center' });
      }
    });

    doc.fontSize(8).fillColor('#888').text(`Generated ${generatedAt}`, 40, 800);
  });
}

/**
 * Simple wrapped-column table. Each row is measured before it is drawn so a row never splits across
 * pages; the header is repeated on every page.
 */
function drawTable(doc, columns, rows, { fontSize = 8, headerFontSize = 8 } = {}) {
  const startX = doc.page.margins.left;
  const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const widths = columns.map((column) => contentWidth * column.width);
  const bottom = doc.page.height - doc.page.margins.bottom - 20;

  const drawHeader = () => {
    const top = doc.y;
    doc.font('Helvetica-Bold').fontSize(headerFontSize).fillColor('#111');
    let x = startX;
    let height = 0;
    columns.forEach((column, index) => {
      doc.text(column.label, x + 2, top + 2, { width: widths[index] - 4 });
      height = Math.max(height, doc.heightOfString(column.label, { width: widths[index] - 4 }));
      x += widths[index];
    });
    doc.y = top + height + 6;
    doc.moveTo(startX, doc.y).lineTo(startX + contentWidth, doc.y).strokeColor('#999').stroke();
    doc.moveDown(0.3);
  };

  drawHeader();

  for (const row of rows) {
    doc.font('Helvetica').fontSize(fontSize).fillColor('#111');
    const heights = row.map((cell, index) =>
      doc.heightOfString(String(cell ?? ''), { width: widths[index] - 4 })
    );
    const height = Math.max(...heights) + 8;

    if (doc.y + height > bottom) {
      doc.addPage();
      drawHeader();
      doc.font('Helvetica').fontSize(fontSize).fillColor('#111');
    }

    const top = doc.y;
    let x = startX;
    row.forEach((cell, index) => {
      doc.text(String(cell ?? ''), x + 2, top + 2, { width: widths[index] - 4 });
      x += widths[index];
    });
    doc.y = top + height;
    doc.moveTo(startX, doc.y).lineTo(startX + contentWidth, doc.y).strokeColor('#e5e7eb').stroke();
    doc.moveDown(0.15);
  }
}

function answersText(answers) {
  return (answers || [])
    .map((answer) => {
      const value = answer.option_label_snapshot || answer.free_text_value || answer.score_snapshot;
      return `${answer.question_text_snapshot}: ${value}`;
    })
    .join('\n');
}

function extraText(extra) {
  return (extra || [])
    .map((field) => `${field?.label ?? ''}: ${field?.value ?? ''}`)
    .join('\n');
}

function feedbackTable(rows, generatedAt) {
  return render(
    (doc) => {
      doc.fontSize(18).text('Feedback Records');
      doc.moveDown(0.2).fontSize(9).fillColor('#666').text(`Generated at ${generatedAt} · ${rows.length} records`);
      doc.moveDown(0.8);

      drawTable(
        doc,
        [
          { label: '#', width: 0.04 },
          { label: 'Submitted', width: 0.1 },
          { label: 'Branch / Location', width: 0.14 },
          { label: 'Customer', width: 0.2 },
          { label: 'Score', width: 0.08 },
          { label: 'Flagged', width: 0.06 },
          { label: 'Case', width: 0.08 },
          { label: 'Answers', width: 0.3 },
        ],
        rows.map((row) => {
          const customer = [
            row.customer_name || 'Anonymous',
            [row.customer_phone, row.customer_email].filter(Boolean).join(' '),
            extraText(row.customer_extra),
          ]
            .filter(Boolean)
            .join('\n');

          return [
            row.id,
            dateTimeString(row.submitted_at),
            `${row.branch?.name ?? '-'} / ${row.location?.name ?? '-'}`,
            customer,
            `${row.overall_score ?? '-'} (${row.rating_band ?? '-'})`,
            row.is_flagged ? 'Yes' : 'No',
            row.feedback_case?.status ?? '-',
            answersText(row.answers),
          ];
        })
      );
    },
    { layout: 'landscape' }
  );
}

function feedbackRecord(submission, generatedAt) {
  return render((doc) => {
    const caseRow = submission.feedback_case;

    doc.fontSize(20).text(`Feedback Record #${submission.id}`);
    doc.moveDown(0.2).fontSize(9).fillColor('#666').text(`Generated at ${generatedAt}`);

    const section = (title) => {
      doc.moveDown(1).fontSize(13).fillColor('#111').text(title);
      doc.moveDown(0.3);
    };
    const fields = (pairs) => {
      doc.font('Helvetica').fontSize(10).fillColor('#111');
      for (const [label, value] of pairs) {
        doc.font('Helvetica-Bold').text(`${label}: `, { continued: true });
        doc.font('Helvetica').text(String(value ?? '-'));
      }
    };

    section('Summary');
    fields([
      ['Submitted', dateTimeString(submission.submitted_at)],
      ['Branch / Location', `${submission.branch?.name ?? '-'} / ${submission.location?.name ?? '-'}`],
      ['Overall score', `${submission.overall_score ?? '-'} (${submission.rating_band ?? '-'})`],
      ['Flagged', submission.is_flagged ? 'Yes' : 'No'],
    ]);
    if (Array.isArray(submission.flag_reasons) && submission.flag_reasons.length > 0) {
      fields([['Flag reasons', submission.flag_reasons.join('; ')]]);
    }

    section('Customer');
    const extras = submission.customer_extra || [];
    fields([
      ['Name', submission.customer_name || 'Anonymous'],
      ['Phone', submission.customer_phone || '-'],
      ['Email', submission.customer_email || '-'],
      ...extras.map((field) => [field?.label ?? '', field?.value ?? '-']),
    ]);

    section('Answers');
    drawTable(
      doc,
      [
        { label: 'Question', width: 0.55 },
        { label: 'Answer', width: 0.45 },
      ],
      (submission.answers || []).map((answer) => [
        answer.category_name_snapshot
          ? `${answer.question_text_snapshot}\n${answer.category_name_snapshot}`
          : answer.question_text_snapshot,
        answer.option_label_snapshot || answer.free_text_value || answer.score_snapshot || '-',
      ]),
      { fontSize: 9 }
    );

    if (caseRow) {
      section(`Case #${caseRow.id} (${caseRow.status})`);
      drawTable(
        doc,
        [
          { label: 'When / Who', width: 0.3 },
          { label: 'Note', width: 0.7 },
        ],
        (caseRow.notes || []).length > 0
          ? caseRow.notes.map((note) => [
            `${dateTimeString(note.created_at)}\n${note.user?.name ?? ''}`,
            note.note,
          ])
          : [['', 'No notes.']],
        { fontSize: 9 }
      );
    }
  });
}

function reportSummary(summary, generatedAt) {
  const number = (value) => {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  };
  const rounded = (value) => String(Math.round((number(value) + Number.EPSILON) * 100) / 100);

  return render((doc) => {
    doc.fontSize(20).text('Feedback Report');
    doc.moveDown(0.2).fontSize(9).fillColor('#666').text(`Generated at ${dateTimeString(generatedAt)}`);
    doc.moveDown(0.8);

    const section = (title) => {
      doc.moveDown(0.8).fontSize(13).fillColor('#111').text(title);
      doc.moveDown(0.3);
    };

    section('Overall');
    drawTable(
      doc,
      [
        { label: 'Metric', width: 0.5 },
        { label: 'Value', width: 0.5 },
      ],
      [
        ['Total responses', summary.overall?.total_responses ?? 0],
        ['Average score', summary.overall?.average_score ?? 0],
        ['Flagged', summary.overall?.flagged_count ?? 0],
      ],
      { fontSize: 10 }
    );

    section('By branch');
    drawTable(
      doc,
      [
        { label: 'Branch', width: 0.5 },
        { label: 'Responses', width: 0.25 },
        { label: 'Average score', width: 0.25 },
      ],
      (summary.by_branch || []).map((row) => [row.name, row.responses, rounded(row.average_score)]),
      { fontSize: 10 }
    );

    section('Question breakdown (lowest first)');
    drawTable(
      doc,
      [
        { label: 'Question', width: 0.45 },
        { label: 'Category', width: 0.25 },
        { label: 'Average', width: 0.15 },
        { label: 'Answers', width: 0.15 },
      ],
      (summary.question_breakdown || []).map((row) => [
        row.question_text_snapshot,
        row.category_name_snapshot,
        rounded(row.average_score),
        row.answers,
      ]),
      { fontSize: 9 }
    );
  });
}

module.exports = { render, qrSheet, feedbackTable, feedbackRecord, reportSummary, dateTimeString };
