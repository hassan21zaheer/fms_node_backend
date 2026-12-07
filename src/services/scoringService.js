// Port of App\Services\ScoringService. Every score is calculated server-side.
const db = require('../db/knex');
const { HttpError } = require('../middleware/errors');
const json = require('../support/json');

const DEFAULT_BANDS = [
  { label: 'Excellent', min: 80, max: 100 },
  { label: 'Good', min: 60, max: 79 },
  { label: 'Needs Attention', min: 40, max: 59 },
  { label: 'Critical', min: 0, max: 39 },
];

function roundTo(value, places) {
  const factor = 10 ** places;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

function whole(value) {
  return String(Number(value).toFixed(2)).replace(/\.?0+$/, '');
}

const blank = (value) => value === null || value === undefined || String(value).trim() === '';

const numeric = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isNaN(number) ? null : number;
};

async function loadQuestions(form) {
  if (Array.isArray(form.questions)) {
    return form.questions.filter((question) => Boolean(question.is_active));
  }

  const questions = await db('questions').where('form_id', form.id).where('is_active', true);
  const [options, categories] = await Promise.all([
    db('question_options').whereIn('question_id', questions.map((question) => question.id)),
    db('form_categories').where('form_id', form.id),
  ]);

  const optionsByQuestion = new Map();
  for (const option of options) {
    const key = Number(option.question_id);
    const list = optionsByQuestion.get(key) || [];
    list.push(option);
    optionsByQuestion.set(key, list);
  }

  const categoryMap = new Map(categories.map((category) => [Number(category.id), category]));

  return questions.map((question) => ({
    ...question,
    options: optionsByQuestion.get(Number(question.id)) || [],
    category: question.form_category_id ? categoryMap.get(Number(question.form_category_id)) || null : null,
  }));
}

function answerScore(question, answer) {
  const value = answer.value ?? null;
  const freeText = answer.free_text ?? null;
  const number = numeric(value);
  const options = question.options || [];

  switch (question.type) {
    case 'text':
      return [null, null, value ?? freeText];

    case 'star': {
      if (number === null || number < 1) return [null, null, freeText];
      const stars = Math.min(5, number);
      return [roundTo(((stars - 1) / 4) * 100, 4), String(stars), freeText];
    }

    case 'nps': {
      if (number === null) return [null, null, freeText];
      const points = Math.max(0, Math.min(10, number));
      return [points * 10, String(points), freeText];
    }

    case 'yes_no': {
      const text = String(value).toLowerCase();
      if (['yes', '1', 'true'].includes(text)) return [100, 'Yes', freeText];
      if (['no', '0', 'false'].includes(text)) return [0, 'No', freeText];
      return [null, null, freeText];
    }

    default: {
      const optionId = answer.option_id ?? null;
      const option = optionId === null ? null : options.find((row) => Number(row.id) === Number(optionId));
      if (option) return [Number(option.score_value), option.label, freeText];

      if (question.type === 'emoji' && options.length === 0 && number !== null && number >= 1) {
        const stars = Math.min(5, number);
        return [roundTo(((stars - 1) / 4) * 100, 4), String(stars), freeText];
      }

      return [null, null, freeText];
    }
  }
}

function combine(buckets) {
  const rows = [];
  let weightedTotal = 0;
  let weightSum = 0;

  for (const [categoryId, bucket] of Object.entries(buckets)) {
    if (bucket.weight <= 0) continue;

    const categoryScore = bucket.total / bucket.weight;
    const categoryWeight = bucket.categoryWeight !== null && bucket.categoryWeight !== undefined
      ? Number(bucket.categoryWeight)
      : bucket.weight;

    weightedTotal += categoryScore * categoryWeight;
    weightSum += categoryWeight;

    rows.push({
      category_id: Number(categoryId) === 0 ? null : Number(categoryId),
      name: bucket.name ?? 'General',
      score: categoryScore,
      weight: categoryWeight,
      share: 0,
    });
  }

  if (weightSum <= 0) {
    return [null, rows.map((row) => ({ ...row, weight: 0 }))];
  }

  const finalRows = rows.map((row) => ({
    ...row,
    weight: roundTo(row.weight, 2),
    share: roundTo((row.weight / weightSum) * 100, 2),
  }));

  return [weightedTotal / weightSum, finalRows];
}

function resolveBand(score, bands) {
  if (score === null) return null;

  for (const band of bands) {
    const min = Number(band.min ?? 0);
    const max = Number(band.max ?? 100);
    if (score >= min && score <= max) return String(band.label ?? 'Unknown');
  }

  return null;
}

function priorityFor(overall) {
  if (overall === null || overall === undefined) return 'medium';
  if (overall < 35) return 'urgent';
  if (overall < 50) return 'high';
  return 'medium';
}

async function evaluate(form, settings, answers, enforceFollowUp = true) {
  const questions = await loadQuestions(form);
  const questionMap = new Map(questions.map((question) => [Number(question.id), question]));

  const answerRows = [];
  const buckets = {};
  const flagReasons = [];
  const criticalLimit = settings.critical_threshold !== null && settings.critical_threshold !== undefined
    ? Number(settings.critical_threshold)
    : 50;

  const ratingBands = json.decode(settings.rating_bands, DEFAULT_BANDS) || DEFAULT_BANDS;

  for (const answer of answers) {
    const question = questionMap.get(Number(answer.question_id ?? 0));
    if (!question) continue;

    const [score, optionLabel, freeText] = answerScore(question, answer);

    answerRows.push({
      question_id: Number(question.id),
      question_text_snapshot: question.text,
      question_type_snapshot: question.type,
      option_label_snapshot: optionLabel,
      score_snapshot: score,
      weight_snapshot: Number(question.weight),
      free_text_value: freeText,
      is_critical_snapshot: Boolean(question.is_critical),
      form_category_id: question.form_category_id === null ? null : Number(question.form_category_id),
      category_name_snapshot: question.category ? question.category.name : null,
    });

    if (score === null || question.type === 'text') continue;

    const weight = Number(question.weight);
    const categoryId = question.form_category_id ?? 0;
    if (!buckets[categoryId]) {
      buckets[categoryId] = {
        total: 0,
        weight: 0,
        name: question.category ? question.category.name : null,
        categoryWeight: question.category ? question.category.weight : null,
      };
    }
    buckets[categoryId].total += score * weight;
    buckets[categoryId].weight += weight;

    if (settings.flag_on_critical_question && question.is_critical && score < criticalLimit) {
      flagReasons.push(`Critical question scored ${whole(score)}, below the limit of ${whole(criticalLimit)}: ${question.text}`);
    }

    if (
      enforceFollowUp
      && question.follow_up_on_low
      && score < Number(question.low_score_threshold)
      && blank(freeText)
    ) {
      throw new HttpError(422, `Follow-up text is required for low score on: ${question.text}`);
    }
  }

  const [overallRaw, categoryRows] = combine(buckets);

  const overall = overallRaw === null ? null : Math.round(overallRaw);
  const categoryScores = categoryRows.map((row) => ({ ...row, score: Math.round(row.score) }));

  const band = resolveBand(overall, ratingBands);

  if (settings.flag_on_overall && overall !== null && overall < Number(settings.flag_threshold ?? 60)) {
    flagReasons.push(`Overall score ${overall} is below the limit of ${whole(settings.flag_threshold ?? 60)}`);
  }

  if (settings.flag_on_category && settings.flag_category_threshold !== null && settings.flag_category_threshold !== undefined) {
    const categoryLimit = Number(settings.flag_category_threshold);
    for (const row of categoryScores) {
      if (row.category_id !== null && row.score < categoryLimit) {
        flagReasons.push(`Category ${row.name} scored ${row.score}, below the limit of ${whole(categoryLimit)}`);
      }
    }
  }

  const reasons = [...new Set(flagReasons)];

  return {
    overall_score: overall,
    rating_band: band,
    is_flagged: reasons.length > 0,
    flag_reasons: reasons,
    category_scores: categoryScores,
    priority: priorityFor(overall),
    answer_rows: answerRows,
  };
}

module.exports = { evaluate, priorityFor, DEFAULT_BANDS };
