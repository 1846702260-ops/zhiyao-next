import 'package:flutter/material.dart';

import 'space_api.dart';
import 'space_strings.dart';

/// The owner can edit text/add/remove individual records without replacing
/// surviving opaque row/item identities. No model is invoked by this editor.
class SpaceRecordEditor extends StatefulWidget {
  const SpaceRecordEditor({super.key, required this.type, this.original});
  final SpaceBlockType type;
  final SpaceBlock? original;
  @override
  State<SpaceRecordEditor> createState() => _SpaceRecordEditorState();
}

class _ItemEdit {
  _ItemEdit(this.id, String text, this.checked) : controller = TextEditingController(text: text);
  final String id;
  final TextEditingController controller;
  bool checked;
}

class _RowEdit {
  _RowEdit(this.id, List<SpaceColumn> columns, Map<String, String> values)
    : cells = {for (final column in columns) column.id: TextEditingController(text: values[column.id] ?? '')};
  final String id;
  final Map<String, TextEditingController> cells;
}

class _SpaceRecordEditorState extends State<SpaceRecordEditor> {
  late final _title = TextEditingController(text: widget.original?.title ?? '');
  late final _text = TextEditingController(text: widget.original?.text ?? '');
  late final _items = [
    for (final item in widget.original?.items ?? const <SpaceItem>[]) _ItemEdit(item.id, item.text, item.checked),
  ];
  late final _columns = widget.original?.columns ?? const <SpaceColumn>[];
  late final _rows = [
    for (final row in widget.original?.rows ?? const <SpaceRow>[]) _RowEdit(row.id, _columns, row.values),
  ];
  final _retired = <TextEditingController>[];
  final _form = GlobalKey<FormState>();
  @override
  void dispose() {
    _title.dispose();
    _text.dispose();
    for (final item in _items) item.controller.dispose();
    for (final row in _rows) {
      for (final controller in row.cells.values) controller.dispose();
    }
    for (final controller in _retired) controller.dispose();
    super.dispose();
  }

  void _save() {
    if (!(_form.currentState?.validate() ?? false)) return;
    Navigator.pop(
      context,
      SpaceBlock(
        id: widget.original?.id ?? newSpaceRequestId(),
        type: widget.type,
        title: _title.text.trim(),
        text: widget.type == SpaceBlockType.text ? _text.text : null,
        items: [for (final item in _items) SpaceItem(item.id, item.controller.text.trim(), item.checked)],
        columns: _columns,
        rows: [
          for (final row in _rows) SpaceRow(row.id, {for (final cell in row.cells.entries) cell.key: cell.value.text}),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final checklist = widget.type == SpaceBlockType.checklist;
    final table = widget.type == SpaceBlockType.table;
    return AlertDialog(
      title: Text(
        checklist
            ? spText(context, '编辑清单', 'Edit checklist')
            : table
            ? spText(context, '编辑表格记录', 'Edit table rows')
            : spText(context, '编辑笔记', 'Edit note'),
      ),
      content: SizedBox(
        width: 440,
        child: Form(
          key: _form,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextFormField(
                  controller: _title,
                  maxLength: 140,
                  decoration: InputDecoration(labelText: spText(context, '标题', 'Title')),
                ),
                if (checklist) ...[
                  for (final item in _items)
                    Row(
                      key: ValueKey(item.id),
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Checkbox(value: item.checked, onChanged: (v) => setState(() => item.checked = v!)),
                        Expanded(
                          child: TextFormField(
                            key: ValueKey('space-record-${item.id}'),
                            controller: item.controller,
                            maxLength: 300,
                            decoration: InputDecoration(labelText: spText(context, '项目', 'Item'), counterText: ''),
                            validator: (v) =>
                                v == null || v.trim().isEmpty ? spText(context, '请输入内容', 'Enter text') : null,
                          ),
                        ),
                        IconButton(
                          tooltip: spText(context, '移除记录', 'Remove item'),
                          icon: const Icon(Icons.remove_circle_outline),
                          onPressed: () => setState(() {
                            _items.remove(item);
                            _retired.add(item.controller);
                          }),
                        ),
                      ],
                    ),
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    key: const ValueKey('space-record-add'),
                    onPressed: _items.length >= 80
                        ? null
                        : () => setState(() {
                            _items.add(_ItemEdit(newSpaceRequestId(), '', false));
                          }),
                    icon: const Icon(Icons.add),
                    label: Text(spText(context, '添加项目', 'Add item')),
                  ),
                ] else if (table) ...[
                  for (final row in _rows)
                    Card(
                      key: ValueKey(row.id),
                      child: Padding(
                        padding: const EdgeInsets.all(8),
                        child: Column(
                          children: [
                            Row(
                              children: [
                                Expanded(child: Text(spText(context, '记录', 'Record'))),
                                IconButton(
                                  tooltip: spText(context, '移除记录', 'Remove row'),
                                  icon: const Icon(Icons.remove_circle_outline),
                                  onPressed: () => setState(() {
                                    _rows.remove(row);
                                    _retired.addAll(row.cells.values);
                                  }),
                                ),
                              ],
                            ),
                            for (final column in _columns)
                              TextFormField(
                                controller: row.cells[column.id],
                                maxLength: 500,
                                decoration: InputDecoration(labelText: column.label, counterText: ''),
                              ),
                          ],
                        ),
                      ),
                    ),
                  OutlinedButton.icon(
                    key: const ValueKey('space-record-add'),
                    onPressed: _rows.length >= 80
                        ? null
                        : () => setState(() {
                            _rows.add(_RowEdit(newSpaceRequestId(), _columns, {}));
                          }),
                    icon: const Icon(Icons.add),
                    label: Text(spText(context, '添加记录', 'Add row')),
                  ),
                ] else
                  TextFormField(
                    controller: _text,
                    minLines: 4,
                    maxLines: 8,
                    maxLength: 8000,
                    decoration: InputDecoration(labelText: spText(context, '文字', 'Text')),
                  ),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(spText(context, '取消', 'Cancel'))),
        FilledButton(
          key: const ValueKey('space-record-save'),
          onPressed: _save,
          child: Text(spText(context, '保存', 'Save')),
        ),
      ],
    );
  }
}
