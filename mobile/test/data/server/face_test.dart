import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:immich_mobile/data/server/face.dart';
import 'package:openapi/api.dart';

AssetFaceResponseDto _face({String? personId, Optional<int?> frameTimestamp = const Optional.absent()}) =>
    AssetFaceResponseDto(
      boundingBoxX1: 0,
      boundingBoxX2: 10,
      boundingBoxY1: 0,
      boundingBoxY2: 10,
      frameTimestamp: frameTimestamp,
      id: 'face-${personId ?? 'none'}-$frameTimestamp',
      imageHeight: 100,
      imageWidth: 100,
      person: personId == null
          ? null
          : PersonResponseDto(
              birthDate: null,
              id: personId,
              isHidden: false,
              name: '',
              otherPeople: const [],
              sharedBy: const [],
              sharedWith: const [],
              thumbnailPath: '',
            ),
    );

Map<String, Object?> _faceJson(String id, {String? personId, int? frameTimestamp, bool withTimestamp = true}) => {
  'id': id,
  'boundingBoxX1': 0,
  'boundingBoxX2': 10,
  'boundingBoxY1': 0,
  'boundingBoxY2': 10,
  'imageHeight': 100,
  'imageWidth': 100,
  'person': personId == null
      ? null
      : {
          'id': personId,
          'name': '',
          'birthDate': null,
          'thumbnailPath': '',
          'isHidden': false,
          'otherPeople': <Object>[],
          'sharedBy': <Object>[],
          'sharedWith': <Object>[],
        },
  if (withTimestamp) 'frameTimestamp': frameTimestamp,
};

void main() {
  group('groupFaceTimestampsByPerson', () {
    test('groups distinct sorted timestamps per person', () {
      final result = groupFaceTimestampsByPerson([
        _face(personId: 'a', frameTimestamp: const Optional.present(9000)),
        _face(personId: 'b', frameTimestamp: const Optional.present(500)),
        _face(personId: 'a', frameTimestamp: const Optional.present(1200)),
        _face(personId: 'a', frameTimestamp: const Optional.present(9000)),
        _face(personId: 'a', frameTimestamp: const Optional.present(0)),
      ]);

      expect(result, {
        'a': [0, 1200, 9000],
        'b': [500],
      });
    });

    test('skips thumbnail faces, unassigned faces and servers without the field', () {
      final result = groupFaceTimestampsByPerson([
        _face(personId: 'a', frameTimestamp: const Optional.present(null)),
        _face(personId: 'a'),
        _face(frameTimestamp: const Optional.present(3000)),
      ]);

      expect(result, isEmpty);
    });
  });

  group('getVideoFrameTimestamps', () {
    FaceApiRepository repository(Object? body) {
      final apiClient = ApiClient(basePath: 'https://demo.immich.app/api')
        ..client = MockClient((request) async {
          expect(request.url.queryParameters['id'], 'asset-1');
          return http.Response(jsonEncode(body), 200);
        });
      return FaceApiRepository(FacesApi(apiClient));
    }

    test('maps the faces of the asset', () async {
      final sut = repository([
        _faceJson('f1', personId: 'a', frameTimestamp: 4000),
        _faceJson('f2', personId: 'a', frameTimestamp: 2000),
        _faceJson('f3', personId: 'b', frameTimestamp: null),
      ]);

      expect(await sut.getVideoFrameTimestamps('asset-1'), {
        'a': [2000, 4000],
      });
    });

    test('is empty for servers without video frame faces', () async {
      final sut = repository([_faceJson('f1', personId: 'a', withTimestamp: false)]);

      expect(await sut.getVideoFrameTimestamps('asset-1'), isEmpty);
    });
  });
}
