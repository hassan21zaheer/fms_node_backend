const db = require('../db/knex');
const { HttpError } = require('../middleware/errors');

const CHOICE_OPTIONS = [
  { label: 'Excellent', score_value: 100 },
  { label: 'Good', score_value: 75 },
  { label: 'Average', score_value: 50 },
  { label: 'Poor', score_value: 25 },
  { label: 'Bad', score_value: 0 },
];

function templates() {
  return {
    hotel: {
      name: 'Hotel Stay Feedback',
      categories: ['Room', 'Cleanliness', 'Staff', 'Service'],
      questions: [
        { text: 'How would you rate your room?', type: 'single_choice', category: 'Room', weight: 1.5, critical: true },
        { text: 'Cleanliness of the room', type: 'single_choice', category: 'Cleanliness', weight: 1.5, critical: true },
        { text: 'Staff friendliness', type: 'star', category: 'Staff', weight: 1, critical: false },
        { text: 'Overall service quality', type: 'nps', category: 'Service', weight: 1, critical: false },
        { text: 'Would you stay with us again?', type: 'yes_no', category: 'Service', weight: 1, critical: false },
        { text: 'Any additional comments?', type: 'text', category: 'Service', weight: 0, critical: false },
      ],
    },
    restaurant: {
      name: 'Restaurant / Café Feedback',
      categories: ['Food', 'Service', 'Ambience', 'Value'],
      questions: [
        { text: 'How was the food quality?', type: 'single_choice', category: 'Food', weight: 1.5, critical: true },
        { text: 'Speed of service', type: 'single_choice', category: 'Service', weight: 1, critical: false },
        { text: 'Staff courtesy', type: 'star', category: 'Service', weight: 1, critical: false },
        { text: 'Ambience and cleanliness', type: 'single_choice', category: 'Ambience', weight: 1, critical: true },
        { text: 'Value for money', type: 'nps', category: 'Value', weight: 1, critical: false },
        { text: 'Anything we should improve?', type: 'text', category: 'Service', weight: 0, critical: false },
      ],
    },
    clinic: {
      name: 'Clinic Visit Feedback',
      categories: ['Care', 'Staff', 'Facilities', 'Overall'],
      questions: [
        { text: 'Quality of care received', type: 'single_choice', category: 'Care', weight: 1.5, critical: true },
        { text: 'Waiting time experience', type: 'single_choice', category: 'Overall', weight: 1, critical: false },
        { text: 'Staff helpfulness', type: 'star', category: 'Staff', weight: 1, critical: false },
        { text: 'Facility cleanliness', type: 'single_choice', category: 'Facilities', weight: 1, critical: true },
        { text: 'Would you recommend us?', type: 'yes_no', category: 'Overall', weight: 1, critical: false },
        { text: 'Additional comments', type: 'text', category: 'Overall', weight: 0, critical: false },
      ],
    },
  };
}

function questionLibrary() {
  const items = [];

  for (const [key, template] of Object.entries(templates())) {
    template.questions.forEach((definition, index) => {
      let options = [];
      if (definition.type === 'single_choice' || definition.type === 'multi_choice') {
        options = CHOICE_OPTIONS;
      } else if (definition.type === 'yes_no') {
        options = [
          { label: 'Yes', score_value: 100 },
          { label: 'No', score_value: 0 },
        ];
      }

      items.push({
        id: `${key}:${index}`,
        group: template.name,
        text: definition.text,
        type: definition.type,
        category: definition.category,
        weight: definition.weight,
        is_critical: definition.critical,
        options,
      });
    });
  }

  return items;
}

async function apply(organizationId, templateKey, branchId = null) {
  const all = templates();
  if (!all[templateKey]) throw new HttpError(422, 'Unknown template.');

  const template = all[templateKey];

  return db.transaction(async (trx) => {
    const now = new Date();
    const [formId] = await trx('forms').insert({
      organization_id: organizationId,
      branch_id: branchId,
      name: template.name,
      is_active: 1,
      created_at: now,
      updated_at: now,
    });

    const categoryMap = {};
    for (const [index, name] of template.categories.entries()) {
      const [categoryId] = await trx('form_categories').insert({
        organization_id: organizationId,
        form_id: formId,
        name,
        sort_order: index + 1,
        is_active: 1,
        created_at: now,
        updated_at: now,
      });
      categoryMap[name] = categoryId;
    }

    for (const [index, definition] of template.questions.entries()) {
      const [questionId] = await trx('questions').insert({
        organization_id: organizationId,
        form_id: formId,
        form_category_id: categoryMap[definition.category] ?? null,
        text: definition.text,
        type: definition.type,
        is_required: definition.type !== 'text' ? 1 : 0,
        sort_order: index + 1,
        weight: definition.weight,
        is_critical: definition.critical ? 1 : 0,
        follow_up_on_low: definition.critical ? 1 : 0,
        low_score_threshold: 40,
        is_active: 1,
        created_at: now,
        updated_at: now,
      });

      if (definition.type === 'single_choice') {
        for (const [optIndex, option] of CHOICE_OPTIONS.entries()) {
          await trx('question_options').insert({
            question_id: questionId,
            label: option.label,
            score_value: option.score_value,
            sort_order: optIndex,
            created_at: now,
            updated_at: now,
          });
        }
      }
    }

    const form = await trx('forms').where('id', formId).first();
    const categories = await trx('form_categories').where('form_id', formId).orderBy('sort_order');
    const questions = await trx('questions').where('form_id', formId).orderBy('sort_order');
    const options = questions.length
      ? await trx('question_options').whereIn('question_id', questions.map((question) => question.id)).orderBy('sort_order')
      : [];
    const optionsByQuestion = new Map();
    for (const option of options) {
      const key = Number(option.question_id);
      optionsByQuestion.set(key, [...(optionsByQuestion.get(key) || []), option]);
    }

    return {
      ...form,
      categories,
      questions: questions.map((question) => ({
        ...question,
        options: optionsByQuestion.get(Number(question.id)) || [],
      })),
    };
  });
}

module.exports = { templates, questionLibrary, apply };
