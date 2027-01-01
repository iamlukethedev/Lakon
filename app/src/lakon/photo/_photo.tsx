// On a phone: from the library or the camera, then made a JPEG that is the right way up.
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { bytesOf, judge, LONGEST, MOST_BYTES, PhotoFrame, Refused, type PhotoProps, type PhotoValue } from './_photo-field';

export { photoReady, type PhotoValue } from './_photo-field';

async function prepare(source: string): Promise<PhotoValue> {
  let picture = await ImageManipulator.manipulate(source).renderAsync();
  let longest = LONGEST;
  for (const compress of [0.85, 0.7, 0.6, 0.5]) {
    if (Math.max(picture.width, picture.height) > longest) {
      const size = picture.width >= picture.height ? { width: longest } : { height: longest };
      picture = await ImageManipulator.manipulate(picture).resize(size).renderAsync();
    }
    const saved = await picture.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
    if (saved.base64 && bytesOf(saved.base64) <= MOST_BYTES) return { uri: saved.uri, data: saved.base64 };
    longest = Math.round(longest * 0.8);
  }
  throw new Refused('That photo is too detailed to send');
}

const OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  quality: 1,
  exif: false,
  // The file as it is kept, so that its size and type are its own.
  preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
};

export function PhotoField(props: PhotoProps) {
  const { max, refusal } = props;
  const sources = [
    {
      title: 'Choose photo',
      async pick(started: () => void) {
        const result = await ImagePicker.launchImageLibraryAsync(OPTIONS);
        const asset = result.assets?.[0];
        if (!asset) return null;
        judge(asset.mimeType, asset.fileSize, max, refusal);
        started();
        return prepare(asset.uri);
      },
    },
    {
      title: 'Take photo',
      async pick(started: () => void) {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) throw new Refused('The camera is not allowed for this app. Allow Camera in the settings, then try again.', true);
        const result = await ImagePicker.launchCameraAsync(OPTIONS).catch(() => {
          throw new Refused('There is no camera to use here. Choose a photo instead.');
        });
        const asset = result.assets?.[0];
        if (!asset) return null;
        // What the camera has just made is large as a matter of course, and is made smaller here.
        started();
        return prepare(asset.uri);
      },
    },
  ];
  return <PhotoFrame {...props} sources={sources} />;
}
