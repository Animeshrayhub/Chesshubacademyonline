'use server';

import { checkRole } from '@/lib/permissions';

import { revalidatePath } from 'next/cache';
import { getPublicGalleryPhotos, addGalleryPhoto, deleteGalleryPhoto } from '@/lib/gallery';

export async function fetchGalleryPhotosAction() {
  const photos = await getPublicGalleryPhotos();
  return { success: true, photos };
}

export async function addGalleryPhotoAction(title: string, imageUrl: string) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false, error: auth.message } as any;
  }
  const success = await addGalleryPhoto(title, imageUrl);
  if (success) {
    revalidatePath('/');
    revalidatePath('/about');
    revalidatePath('/dashboard/admin/gallery');
  }
  return { success };
}

export async function deleteGalleryPhotoAction(id: string) {
  {
    const auth = await checkRole(['ADMIN']);
    if (!auth.ok) return { success: false, error: auth.message } as any;
  }
  const success = await deleteGalleryPhoto(id);
  if (success) {
    revalidatePath('/');
    revalidatePath('/about');
    revalidatePath('/dashboard/admin/gallery');
  }
  return { success };
}
