import 'package:dsh_app/ui/companion/muse_model_route.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

const q4 = ModelSelection(provider: 'custom-q4', model: 'Qwen4-local', reasoningEffort: 'high');
const v41 = ModelSelection(provider: 'antdigital-maas', model: 'deepseek-v4.1-flash-1214', reasoningEffort: 'off');

final catalog = ModelCatalog.fromJson({
  'default': v41.toJson(),
  'routableProviders': ['custom-q4', 'antdigital-maas'],
  'groups': [
    {
      'id': 'custom-q4',
      'models': [
        {
          'id': 'Qwen4-local',
          'name': 'Q4',
          'reasoning': {
            'efforts': [
              {'id': 'high'},
            ],
          },
        },
      ],
    },
    {
      'id': 'antdigital-maas',
      'models': [
        {
          'id': 'deepseek-v4.1-flash-1214',
          'name': 'V4.1',
          'reasoning': {
            'efforts': [
              {'id': 'off'},
            ],
          },
        },
      ],
    },
  ],
  'failures': [],
});

UnknownEvent header(int seq, Object? config) =>
    UnknownEvent(seq, DateTime.utc(2026, 12, 31, 0, 0, seq), 'request/header', {
      'header': {'config': config},
    });

void main() {
  test('owner default follows the exact live Work model AND its effort; host is fallback', () {
    expect(museModelDefault(catalog, q4), same(q4));
    expect(sameMuseModel(museModelDefault(catalog, null), v41), isTrue);
    const unsupported = ModelSelection(provider: 'custom-q4', model: 'Qwen4-local', reasoningEffort: 'ultra');
    expect(sameMuseModel(museModelDefault(catalog, unsupported), v41), isTrue);
    expect(museModelDefault(null, q4), isNull);
    expect(sameMuseModel(q4, v41), isFalse);
  });

  test('actual header uses provider model and effort, never inferred UI choice', () {
    final evidence = museRequestedModelFromEvent(header(1, v41.toJson()));
    expect(evidence?.selection.provider, v41.provider);
    expect(evidence?.selection.reasoningEffort, 'off');
    expect(evidence?.seq, 1);
    expect(
      museRequestedModelFromEvent(header(2, {'provider': 'custom-q4', 'model': 'Qwen4-local'}))
          ?.selection
          .reasoningEffort,
      isNull,
    );
    expect(museRequestedModelFromEvent(header(3, {'provider': 'not a route', 'model': 'm'})), isNull);
  });

  test('evidence index does not leak previous host/session or claim stale request after malformed header', () {
    final index = MuseRequestedModelIndex();
    final fresh = [header(1, v41.toJson()), header(2, q4.toJson())];
    expect(index.update('ownerA', fresh)?.selection.model, q4.model);
    expect(index.update('ownerB', const [])?.selection, isNull);
    expect(
      index.update('ownerB', [
        ...fresh,
        header(3, {'model': 'unknown'}),
      ]),
      isNull,
    );
  });
}
