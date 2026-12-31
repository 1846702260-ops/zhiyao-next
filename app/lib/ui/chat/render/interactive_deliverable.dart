import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_flutter/a2ui_flutter.dart';
import 'package:a2ui_flutter/v0_9/basic_catalog.dart';
import 'package:flutter/material.dart';
import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'surface_document.dart';

String _money(int cents) => '${cents ~/ 100}.${(cents % 100).toString().padLeft(2, "0")}';

class InteractiveDeliverable extends StatefulWidget {
  const InteractiveDeliverable({required this.document, required this.revision, required this.store, super.key});
  final SurfaceDocument document;
  final String revision;
  final SharedPreferences store;
  @override
  State<InteractiveDeliverable> createState() => _InteractiveDeliverableState();
}

class _InteractiveDeliverableState extends State<InteractiveDeliverable> {
  late final MessageProcessor<ComponentImplementation> processor;
  SurfaceDocument get doc => widget.document;
  String get draft => 'surface.v1.${widget.revision}';
  late List<int> counts;
  final invalid = <int>{};
  int generation = 0;

  @override
  void initState() {
    super.initState();
    counts = [for (final row in doc.rows) row.count];
    final stored = widget.store.getStringList(draft)?.map(int.tryParse).toList();
    if (stored != null &&
        stored.length == counts.length &&
        stored.every((n) => n != null && n >= 0 && n <= (doc.calculator ? 99999 : 1))) {
      counts = stored.cast<int>().toList();
    }
    processor = MessageProcessor<ComponentImplementation>(
      catalogs: [
        CatalogImplementation(
          id: surfaceCatalog,
          components: [
            for (final type in ['Calculator', 'Comparison'])
              ComponentImplementation(
                name: type,
                schema: Schema.object(properties: {'source': CommonSchemas.dynamicString}, required: ['source']),
                builder: (context, node, props, child) => Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text('来源 · ${props.string("source") ?? ""}'),
                    const SizedBox(height: 16),
                    if (type == 'Calculator') calculator() else comparison(),
                  ],
                ),
              ),
          ],
          functions: const [],
          definitions: BasicComponents.api.definitions,
        ),
      ],
      validationConfig: ValidationConfig.strict,
    );
    processor.processMessages(doc.messages);
  }

  @override
  void dispose() {
    changes.dispose();
    processor.model.dispose();
    super.dispose();
  }

  final changes = ValueNotifier<int>(0);
  final quantity = RegExp(r'^[0-9]{1,5}$');

  void change(int index, int? value) {
    if (value == null) {
      invalid.add(index);
    } else {
      invalid.remove(index);
      counts[index] = value;
      widget.store.setStringList(draft, counts.map((n) => n.toString()).toList());
    }
    if (doc.calculator) {
      changes.value++;
    } else {
      setState(() {});
    }
  }

  int get sum => counts.indexed.fold(0, (acc, pair) => acc + pair.$2 * doc.rows[pair.$1].cents);

  Widget calculator() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (i, row) in doc.rows.indexed)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${row.name} · ¥${_money(row.cents)}'),
                TextFormField(
                  key: ValueKey('$generation-$i'),
                  initialValue: counts[i].toString(),
                  keyboardType: TextInputType.number,
                  decoration: InputDecoration(labelText: '${row.name}数量'),
                  autovalidateMode: AutovalidateMode.onUserInteraction,
                  validator: (s) => quantity.hasMatch(s ?? '') ? null : '请输入 0 至 99999 的整数',
                  onChanged: (s) => change(i, quantity.hasMatch(s) ? int.tryParse(s) : null),
                ),
              ],
            ),
          ),
        ValueListenableBuilder(
          valueListenable: changes,
          builder: (context, _, child) => Semantics(
            liveRegion: true,
            child: Text(
              invalid.isEmpty ? '合计 ¥${_money(sum)}' : '请检查数量',
              style: Theme.of(context).textTheme.titleLarge,
            ),
          ),
        ),
      ],
    );
  }

  Widget comparison() => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Wrap(
        spacing: 8,
        children: [
          for (final (i, row) in doc.rows.indexed)
            FilterChip(label: Text(row.name), selected: counts[i] == 1, onSelected: (yes) => change(i, yes ? 1 : 0)),
        ],
      ),
      if (!counts.contains(1))
        const Text('请选择方案')
      else
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Table(
            defaultColumnWidth: const FixedColumnWidth(118),
            border: TableBorder.symmetric(inside: BorderSide(color: Theme.of(context).dividerColor)),
            children: [
              for (int c = -1; c < doc.columns.length; c++)
                TableRow(
                  children: [
                    for (final s in [
                      c < 0 ? '方案' : doc.columns[c],
                      for (final (i, row) in doc.rows.indexed)
                        if (counts[i] == 1) c < 0 ? row.name : row.values[c],
                    ])
                      Padding(padding: const EdgeInsets.all(10), child: Text(s)),
                  ],
                ),
            ],
          ),
        ),
    ],
  );

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
    padding: const EdgeInsets.all(20),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(doc.title, style: Theme.of(context).textTheme.headlineSmall),
        Text('原始摘要 · ${doc.summary}'),
        const SizedBox(height: 12),
        A2uiSurface(key: ValueKey(generation), surface: processor.model.getSurface('main')!),
        OutlinedButton(
          onPressed: () => setState(() {
            generation++;
            invalid.clear();
            counts = [for (final row in doc.rows) row.count];
            widget.store.remove(draft);
          }),
          child: const Text('重置'),
        ),
      ],
    ),
  );
}
